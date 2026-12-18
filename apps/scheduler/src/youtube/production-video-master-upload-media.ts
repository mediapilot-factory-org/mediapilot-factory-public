import { createReadStream } from "node:fs";

import type {
  ProductionVideoMasterStorage,
  YoutubePrivateUploadMediaStorage,
} from "@mediapilot/application";

export class ProductionVideoMasterUploadMediaStorage
implements YoutubePrivateUploadMediaStorage {
  public constructor(private readonly storage: ProductionVideoMasterStorage) {}

  public async materialize(expected: Readonly<{
    objectKey: string;
    sha256: string;
    totalBytes: number;
  }>) {
    const materialized = await this.storage.materialize(expected.objectKey);
    if (
      materialized.object.objectKey !== expected.objectKey ||
      materialized.object.mimeType !== "video/mp4" ||
      materialized.object.sha256 !== expected.sha256 ||
      materialized.object.sizeBytes !== expected.totalBytes ||
      materialized.file.sha256 !== expected.sha256 ||
      materialized.file.sizeBytes !== expected.totalBytes
    ) {
      await materialized.file.cleanup();
      throw new Error("Materialized YouTube FinalMedia diverges from durable authority.");
    }
    return Object.freeze({
      sizeBytes: materialized.file.sizeBytes,
      sha256: materialized.file.sha256,
      openRange(startByte: number, endByte: number) {
        if (
          !Number.isSafeInteger(startByte) ||
          !Number.isSafeInteger(endByte) ||
          startByte < 0 ||
          endByte < startByte ||
          endByte >= materialized.file.sizeBytes
        ) throw new Error("YouTube upload byte range is invalid.");
        return createReadStream(materialized.file.filePath, { start: startByte, end: endByte });
      },
      cleanup: materialized.file.cleanup,
    });
  }
}
