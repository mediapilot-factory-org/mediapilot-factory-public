#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const localHeaders = ["execution_id", "database", "schedule_uuid", "filename", "created_at", "status", "s3_uploaded", "size_bytes"];
const r2Headers = ["object_key", "last_modified", "size_bytes", "etag"];
const backupNamePattern = /^pg-dump-mediapilot_factory-([0-9]{10})-([A-Za-z0-9_-]{8,64})\.dmp(?:\.age)?$/u;

function parseCsv(text) {
  if (typeof text !== "string" || text.length === 0) throw new Error("CSV input is empty");
  const records = [];
  let record = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field === "") quoted = true;
    else if (character === ",") {
      record.push(field);
      field = "";
    } else if (character === "\n") {
      record.push(field.replace(/\r$/u, ""));
      records.push(record);
      record = [];
      field = "";
    } else field += character;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  if (field !== "" || record.length > 0) {
    record.push(field.replace(/\r$/u, ""));
    records.push(record);
  }
  return records.filter((row) => row.some((value) => value !== ""));
}

function csvObjects(text, expectedHeaders) {
  const rows = parseCsv(text);
  const headers = rows.shift();
  if (JSON.stringify(headers) !== JSON.stringify(expectedHeaders)) throw new Error(`CSV headers must be exactly ${expectedHeaders.join(",")}`);
  return rows.map((values, index) => {
    if (values.length !== expectedHeaders.length) throw new Error(`CSV row ${index + 2} has an incompatible shape`);
    return Object.fromEntries(expectedHeaders.map((header, column) => [header, values[column]]));
  });
}

function timestamp(value, label) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(`${label} must be canonical UTC ISO 8601`);
  return value;
}

function bytes(value, label) {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) throw new Error(`${label} size must be a non-negative integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} size exceeds the safe bound`);
  return parsed;
}

export function parseCoolifyCsv(text) {
  return csvObjects(text, localHeaders).map((row, index) => {
    if (!new Set(["true", "false"]).has(row.s3_uploaded)) throw new Error(`Coolify row ${index + 2} s3_uploaded must be a boolean`);
    return {
      executionId: row.execution_id,
      database: row.database,
      scheduleUuid: row.schedule_uuid,
      filename: row.filename,
      createdAt: timestamp(row.created_at, `Coolify row ${index + 2} created_at`),
      status: row.status,
      s3Uploaded: row.s3_uploaded === "true",
      sizeBytes: bytes(row.size_bytes, `Coolify row ${index + 2}`),
    };
  });
}

export function parseR2Csv(text) {
  return csvObjects(text, r2Headers).map((row, index) => ({
    objectKey: row.object_key,
    lastModified: timestamp(row.last_modified, `R2 row ${index + 2} last_modified`),
    sizeBytes: bytes(row.size_bytes, `R2 row ${index + 2}`),
    etag: row.etag,
  }));
}

function backupIdentity(name) {
  const match = backupNamePattern.exec(name);
  if (!match) return null;
  return { createdAtMs: Number(match[1]) * 1000, executionPart: match[2] };
}

function orderBackups(left, right) {
  return right.createdAtMs - left.createdAtMs || left.name.localeCompare(right.name);
}

function diagnostic(severity, code, entry, details = {}) {
  return { severity, code, ...(entry ? { name: entry.name } : {}), ...details };
}

export function simulateRetention({ localEntries, r2Entries, asOf, expectedDatabase, expectedScheduleUuid }) {
  const asOfMs = Date.parse(timestamp(asOf, "asOf"));
  if (!Array.isArray(localEntries) || !Array.isArray(r2Entries)) throw new Error("Retention inventories must be arrays");
  const diagnostics = [];
  const localByName = new Map();
  const localEligible = [];
  const seenExecutionIds = new Set();

  for (const entry of localEntries) {
    const date = entry.createdAt.slice(0, 10);
    if (!entry.executionId || seenExecutionIds.has(entry.executionId)) diagnostics.push(diagnostic("BLOCK", "DUPLICATE_LOCAL_EXECUTION", null, { date }));
    seenExecutionIds.add(entry.executionId);
    if (entry.database !== expectedDatabase || entry.scheduleUuid !== expectedScheduleUuid) diagnostics.push(diagnostic("BLOCK", "LOCAL_SCOPE_MISMATCH", null, { date }));
    if (Date.parse(entry.createdAt) > asOfMs) diagnostics.push(diagnostic("BLOCK", "FUTURE_LOCAL_EXECUTION", null, { date }));
    if (entry.status === "failed") {
      if (entry.filename !== "" || entry.sizeBytes !== 0) diagnostics.push(diagnostic("BLOCK", "FAILED_EXECUTION_WITH_ARCHIVE", entry.filename ? { name: entry.filename } : null, { date }));
      else diagnostics.push(diagnostic("INFO", "FAILED_EXECUTION_NO_ARCHIVE", null, { date }));
      continue;
    }
    if (entry.status !== "success") {
      diagnostics.push(diagnostic("BLOCK", "UNKNOWN_LOCAL_STATUS", entry.filename ? { name: entry.filename } : null, { date }));
      continue;
    }
    const identity = backupIdentity(entry.filename);
    if (!identity) {
      diagnostics.push(diagnostic("BLOCK", "INVALID_BACKUP_NAME", { name: entry.filename }, { date }));
      continue;
    }
    if (identity.createdAtMs !== Date.parse(entry.createdAt)) diagnostics.push(diagnostic("BLOCK", "BACKUP_NAME_TIMESTAMP_MISMATCH", { name: entry.filename }, { date }));
    if (entry.sizeBytes <= 0) diagnostics.push(diagnostic("BLOCK", "EMPTY_LOCAL_ARCHIVE", { name: entry.filename }, { date }));
    if (localByName.has(entry.filename)) diagnostics.push(diagnostic("BLOCK", "DUPLICATE_LOCAL_FILENAME", { name: entry.filename }, { date }));
    const normalized = { ...entry, name: entry.filename, createdAtMs: identity.createdAtMs };
    localByName.set(entry.filename, normalized);
    localEligible.push(normalized);
  }

  const r2ByName = new Map();
  const r2Eligible = [];
  const seenObjectKeys = new Set();
  for (const entry of r2Entries) {
    const name = basename(entry.objectKey);
    const date = entry.lastModified.slice(0, 10);
    if (!entry.objectKey || seenObjectKeys.has(entry.objectKey)) diagnostics.push(diagnostic("BLOCK", "DUPLICATE_R2_OBJECT_KEY", { name }, { date }));
    seenObjectKeys.add(entry.objectKey);
    const identity = backupIdentity(name);
    if (!identity) {
      diagnostics.push(diagnostic("BLOCK", "INVALID_BACKUP_NAME", { name }, { date }));
      continue;
    }
    if (Date.parse(entry.lastModified) > asOfMs) diagnostics.push(diagnostic("BLOCK", "FUTURE_R2_OBJECT", { name }, { date }));
    if (Date.parse(entry.lastModified) < identity.createdAtMs) diagnostics.push(diagnostic("BLOCK", "R2_TIME_PRECEDES_BACKUP", { name }, { date }));
    if (entry.sizeBytes <= 0) diagnostics.push(diagnostic("BLOCK", "EMPTY_R2_ARCHIVE", { name }, { date }));
    if (r2ByName.has(name)) diagnostics.push(diagnostic("BLOCK", "DUPLICATE_R2_FILENAME", { name }, { date }));
    const normalized = { ...entry, name, createdAtMs: identity.createdAtMs };
    r2ByName.set(name, normalized);
    r2Eligible.push(normalized);
  }

  const earliestR2BackupMs = r2Eligible.reduce((minimum, entry) => Math.min(minimum, entry.createdAtMs), Number.POSITIVE_INFINITY);
  const latestR2BackupMs = r2Eligible.reduce((maximum, entry) => Math.max(maximum, entry.createdAtMs), Number.NEGATIVE_INFINITY);

  for (const local of localEligible) {
    const remote = r2ByName.get(local.name);
    const date = local.createdAt.slice(0, 10);
    if (local.s3Uploaded && !remote) diagnostics.push(diagnostic("BLOCK", "COOLIFY_S3_STATUS_FALSE_POSITIVE", local, { date }));
    if (!local.s3Uploaded && remote) diagnostics.push(diagnostic("INFO", "COOLIFY_S3_STATUS_FALSE_NEGATIVE", local, { date }));
    if (!local.s3Uploaded && !remote && local.createdAtMs >= earliestR2BackupMs && local.createdAtMs <= latestR2BackupMs) {
      diagnostics.push(diagnostic("INFO", "S3_UPLOAD_FAILED_LOCAL_ARCHIVE_PRESERVED", local, { date }));
    }
    if (remote && remote.sizeBytes !== local.sizeBytes) diagnostics.push(diagnostic("BLOCK", "LOCAL_R2_SIZE_MISMATCH", local, { date }));
  }
  for (const remote of r2Eligible) {
    if (!localByName.has(remote.name)) diagnostics.push(diagnostic("BLOCK", "R2_OBJECT_WITHOUT_LOCAL_EXECUTION", remote, { date: new Date(remote.createdAtMs).toISOString().slice(0, 10) }));
  }

  const localOrdered = [...localEligible].sort(orderBackups);
  const r2Ordered = [...r2Eligible].sort(orderBackups);
  const localKeep = localOrdered.slice(0, 7).map((entry) => entry.name);
  const r2Keep = r2Ordered.slice(0, 7).map((entry) => entry.name);
  const localKeepSet = new Set(localKeep);
  const r2KeepSet = new Set(r2Keep);
  diagnostics.sort((left, right) => left.code.localeCompare(right.code) || (left.name ?? "").localeCompare(right.name ?? "") || (left.date ?? "").localeCompare(right.date ?? ""));

  return {
    schemaVersion: "g03-backup-retention-dry-run.v1",
    dryRun: true,
    actionAuthorized: false,
    asOf,
    policy: {
      local: { count: 7, days: 0, volumeGb: 0 },
      r2: { count: 7, days: 0, volumeGb: 0, lifecycleRule: false },
    },
    input: { localCount: localEntries.length, r2Count: r2Entries.length },
    blocked: diagnostics.some((item) => item.severity === "BLOCK"),
    diagnostics,
    local: { keep: localKeep, candidates: localOrdered.slice(7).map((entry) => entry.name) },
    r2: { keep: r2Keep, candidates: r2Ordered.slice(7).map((entry) => entry.name) },
    comparison: {
      bothKeep: localKeep.filter((name) => r2KeepSet.has(name)),
      localOnlyKeep: localKeep.filter((name) => !r2KeepSet.has(name)),
      r2OnlyKeep: r2Keep.filter((name) => !localKeepSet.has(name)),
    },
  };
}

function argumentsMap(values) {
  const options = {};
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!name?.startsWith("--") || value === undefined || value.startsWith("--")) throw new Error("Retention dry run requires explicit option values");
    const key = name.slice(2);
    if (options[key] !== undefined) throw new Error(`Retention option --${key} is duplicated`);
    options[key] = value;
  }
  return options;
}

function required(options, name) {
  if (!options[name]) throw new Error(`Retention dry run requires --${name}`);
  return options[name];
}

export async function main(argv = process.argv.slice(2)) {
  const options = argumentsMap(argv);
  const localCsv = await readFile(required(options, "local-csv"), "utf8");
  const r2Csv = await readFile(required(options, "r2-csv"), "utf8");
  const report = simulateRetention({
    localEntries: parseCoolifyCsv(localCsv),
    r2Entries: parseR2Csv(r2Csv),
    asOf: required(options, "as-of"),
    expectedDatabase: options.database ?? "mediapilot_factory",
    expectedScheduleUuid: required(options, "schedule-uuid"),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.blocked) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Retention dry run failed"}\n`);
    process.exitCode = 1;
  });
}
