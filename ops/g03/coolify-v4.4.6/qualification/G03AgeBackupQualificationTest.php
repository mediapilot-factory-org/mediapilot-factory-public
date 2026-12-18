<?php

use App\Events\BackupCreated;
use App\Jobs\DatabaseBackupJob;
use App\Models\Environment;
use App\Models\InstanceSettings;
use App\Models\PrivateKey;
use App\Models\Project;
use App\Models\S3Storage;
use App\Models\ScheduledDatabaseBackup;
use App\Models\ScheduledDatabaseBackupExecution;
use App\Models\ScheduledJobDelivery;
use App\Models\Server;
use App\Models\StandaloneDocker;
use App\Models\Team;
use App\Notifications\Database\BackupFailed;
use App\Notifications\Database\BackupSuccess;
use App\Notifications\Database\BackupSuccessWithS3Warning;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Process;
use Illuminate\Support\Facades\Storage;

uses(RefreshDatabase::class)->group('g03-qualification');

// Qualification-only tests in the disposable upstream checkout. Process::fake is
// the SSH boundary: no production helper or job method is replaced. Successful
// SSH results do not prove encryption, shell atomicity, or real Docker behavior.
beforeEach(function () {
    $this->g03PreviousEnvironment = [];
    foreach ([
        'MEDIAPILOT_G03_BACKUP_ENFORCEMENT',
        'MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID',
        'MEDIAPILOT_G03_AGE_RECIPIENT',
        'MEDIAPILOT_G03_AGE_HELPER_IMAGE',
    ] as $name) {
        $this->g03PreviousEnvironment[$name] = getenv($name);
    }

    Server::flushIdentityMap();
    Storage::fake('ssh-keys');
    Storage::fake('ssh-mux');
    config(['constants.ssh.mux_enabled' => false]);
    Event::fake([BackupCreated::class]);
    Notification::fake();
    InstanceSettings::unguarded(fn () => InstanceSettings::firstOrCreate(['id' => 0]));

    $this->team = Team::factory()->create(['name' => 'G03 Qualification']);
    $this->team->emailNotificationSettings->update([
        'smtp_enabled' => true,
        'backup_success_email_notifications' => true,
        'backup_failure_email_notifications' => true,
    ]);
    $this->server = Server::factory()->create([
        'user' => 'root',
        'team_id' => $this->team->id,
        'private_key_id' => PrivateKey::factory()->create(['team_id' => $this->team->id])->id,
    ]);
    $this->server->settings()->update(['is_reachable' => true, 'is_usable' => true]);
    $this->destination = StandaloneDocker::where('server_id', $this->server->id)->firstOrFail();
    $project = Project::factory()->create(['team_id' => $this->team->id]);
    $this->environment = Environment::factory()->create(['project_id' => $project->id]);
    $this->database = create_standalone_postgresql($this->environment->id, $this->destination, [
        'postgres_db' => 'mediapilot_factory',
        'status' => 'running:healthy',
    ]);
    $this->backup = g03AgeQualificationSchedule($this->database, $this->team);

    putenv('MEDIAPILOT_G03_BACKUP_ENFORCEMENT=required');
    putenv('MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID='.$this->backup->uuid);
    // Syntactically accepted fixtures, deliberately not real keys or images.
    putenv('MEDIAPILOT_G03_AGE_RECIPIENT=age1'.str_repeat('q', 58));
    putenv('MEDIAPILOT_G03_AGE_HELPER_IMAGE=g03.invalid/age@sha256:'.str_repeat('a', 64));
});

afterEach(function () {
    foreach ($this->g03PreviousEnvironment ?? [] as $name => $value) {
        putenv($value === false ? $name : $name.'='.$value);
    }
});

function g03AgeQualificationSchedule(Model $database, Team $team, array $overrides = []): ScheduledDatabaseBackup
{
    $backup = new ScheduledDatabaseBackup;
    $backup->forceFill([
        'enabled' => true,
        'save_s3' => false,
        'frequency' => 'daily',
        'timeout' => 60,
        'dump_all' => false,
        'databases_to_backup' => 'mediapilot_factory',
        'database_id' => $database->id,
        'database_type' => $database->getMorphClass(),
        'team_id' => $team->id,
        ...$overrides,
    ])->save();

    return $backup->fresh();
}

/**
 * Fake only process execution; retain the real SSH command builder and error
 * propagation. A failure is injected at the emitted command's external boundary.
 *
 * @return Collection<int, string>
 */
function g03AgeQualificationSsh(?string $failureNeedle = null, int $exitCode = 0, string $error = ''): Collection
{
    $commands = collect();
    Process::fake(function ($process) use ($commands, $failureNeedle, $exitCode, $error) {
        $command = is_array($process->command) ? implode(' ', $process->command) : $process->command;
        $commands->push($command);
        if ($failureNeedle !== null && str_contains($command, $failureNeedle)) {
            return Process::result(errorOutput: $error, exitCode: $exitCode);
        }

        return Process::result(output: str_contains($command, 'du -b') ? '128' : '');
    });

    return $commands;
}

// Catches a routing regression that emits a plaintext dump or loses the suffix,
// success audit, completion timestamp, or team success notification.
it('records the protected PostgreSQL backup only as a completed age archive', function () {
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($this->backup))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success')
        ->and($execution->database_name)->toBe('mediapilot_factory')
        ->and($execution->filename)->toEndWith('-'.$execution->uuid.'.dmp.age')
        ->and($execution->size)->toBe(128)
        ->and($execution->s3_uploaded)->toBeNull()
        ->and($execution->local_storage_deleted)->toBeFalse()
        ->and($execution->finished_at)->not->toBeNull();
    $dump = $commands->first(fn (string $command) => str_contains($command, 'pg_dump'));
    expect($dump)->toContain('pg_dump --format=custom', '--encrypt --recipient', '.dmp.age.part')
        ->not->toContain('pg_dumpall');
    expect($commands->filter(fn (string $command) => str_contains($command, 'mc cp')))->toBeEmpty();
    Notification::assertSentTo($this->team, BackupSuccess::class);
    Notification::assertNotSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccessWithS3Warning::class);
});

// Catches treating a failing producer/encryptor/finalizer/SSH command as success
// or sending its unfinalized path to S3. Real shell stage behavior is separate.
it('records a protected backup command failure without uploading or deleting the final archive', function (int $exitCode, string $error) {
    $this->backup->update(['save_s3' => true]);
    $commands = g03AgeQualificationSsh('pg_dump', $exitCode, $error);

    (new DatabaseBackupJob($this->backup->fresh()))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('failed')
        ->and($execution->filename)->toBeNull()
        ->and($execution->size)->toBe(0)
        ->and($execution->s3_uploaded)->toBeNull()
        ->and($execution->finished_at)->not->toBeNull()
        ->and($execution->message)->toContain($error)
        ->and($commands)->toHaveCount(1);
    Notification::assertSentTo($this->team, BackupFailed::class, fn (BackupFailed $notification) => str_contains($notification->output, $error));
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
    Notification::assertNotSentTo($this->team, BackupSuccessWithS3Warning::class);
})->with([
    'producer failure' => [73, 'G03 pipeline failed (pg_dump=1 age=0)'],
    'age failure' => [73, 'G03 pipeline failed (pg_dump=0 age=1)'],
    'pre-existing final collision' => [70, 'G03 simulated existing final collision'],
    'finalization failure' => [1, 'G03 simulated sync or finalization failure'],
    'SSH timeout' => [124, 'G03 simulated command timeout'],
    'SSH interruption' => [130, 'G03 simulated interrupted command'],
]);

// Catches losing a positive size check after a nominally successful SSH command.
it('refuses a protected backup whose final size cannot be established', function () {
    $commands = g03AgeQualificationSsh('du -b', 1, 'G03 simulated final path unavailable');

    (new DatabaseBackupJob($this->backup))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('failed')
        ->and($execution->filename)->toBeNull()
        ->and($execution->finished_at)->not->toBeNull()
        ->and($commands)->toHaveCount(2);
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
});

// S3 uses its real Eloquent model and connection validation. Only the external
// filesystem adapter is replaced by an empty local disk; the literal IP avoids
// DNS queries and every remote Docker/MinIO command still traverses Process.
it('keeps local success and the encrypted archive when the native S3 transfer fails', function () {
    Storage::fake('g03-s3-qualification');
    $disk = Storage::disk('g03-s3-qualification');
    // Proxy the initialized manager: a fresh partial mock has no application
    // and breaks the real SSH key disk lookup before the dump even runs.
    $storage = Mockery::mock(Storage::getFacadeRoot());
    $storage->shouldReceive('build')->andReturn($disk);
    Storage::swap($storage);
    $s3 = S3Storage::create([
        'name' => 'G03 qualification only',
        'team_id' => $this->team->id,
        'region' => 'us-east-1',
        'key' => 'qualification-key',
        'secret' => 'qualification-secret',
        'bucket' => 'g03-qualification',
        'endpoint' => 'https://93.184.216.34',
    ]);
    $this->backup->update(['save_s3' => true, 'disable_local_backup' => true, 's3_storage_id' => $s3->id]);
    $commands = g03AgeQualificationSsh('mc cp', 1, 'G03 simulated S3 copy failure');

    (new DatabaseBackupJob($this->backup->fresh()))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success', (string) $execution->message)
        ->and($execution->s3_uploaded)->toBeFalse()
        ->and($execution->local_storage_deleted)->toBeFalse()
        ->and($execution->filename)->toEndWith('.dmp.age')
        ->and($execution->size)->toBe(128)
        ->and($execution->finished_at)->not->toBeNull()
        ->and($execution->message)->toContain('Warning: S3 upload failed:', 'G03 simulated S3 copy failure');
    $upload = $commands->first(fn (string $command) => str_contains($command, 'mc cp'));
    expect($upload)->not->toBeNull();
    expect($upload)->toContain($execution->filename, ':ro')->not->toContain('.dmp.age.part');
    // The upload batch legitimately removes its Docker helper and also mounts
    // the archive. Match unlink's file argument, not those two unrelated tokens.
    expect($commands->contains(fn (string $command) => str_contains($command, 'rm -f '.escapeshellarg($execution->filename))))->toBeFalse();
    Notification::assertSentTo($this->team, BackupSuccessWithS3Warning::class);
    Notification::assertNotSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
});

// These invalid configurations must stop before dumping. The current patch
// validates before creating an execution: assert the warning notification rather
// than inventing a failed execution row that the implementation does not write.
it('refuses invalid protected scope or configuration before issuing a dump', function (string $scenario, string $message) {
    match ($scenario) {
        'wrong database' => $this->backup->update(['databases_to_backup' => 'other_database']),
        'wrong schedule' => putenv('MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID=another-schedule'),
        'full dump' => $this->backup->update(['dump_all' => true]),
        'missing schedule' => putenv('MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID'),
        'missing recipient' => putenv('MEDIAPILOT_G03_AGE_RECIPIENT'),
        'invalid helper' => putenv('MEDIAPILOT_G03_AGE_HELPER_IMAGE=g03.invalid/age:latest'),
    };
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($this->backup->fresh()))->handle();

    expect($commands)->toBeEmpty()
        ->and(ScheduledDatabaseBackupExecution::query()->count())->toBe(0);
    Notification::assertSentTo($this->team, BackupFailed::class, fn (BackupFailed $notification) => str_contains($notification->output, $message));
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->with([
    'wrong database' => ['wrong database', 'must dump only mediapilot_factory'],
    'wrong schedule' => ['wrong schedule', 'refused outside the configured schedule'],
    'full dump' => ['full dump', 'must dump only mediapilot_factory'],
    'missing schedule UUID' => ['missing schedule', 'schedule UUID is required'],
    'missing recipient' => ['missing recipient', 'recipient is missing or invalid'],
    'unpinned helper' => ['invalid helper', 'must be pinned by sha256 digest'],
]);

// Catches mistakenly applying G03 encryption to an unrelated specific PG dump.
it('preserves the native specific PostgreSQL backup outside the target schedule', function () {
    $other = g03AgeQualificationSchedule($this->database, $this->team, ['databases_to_backup' => 'other_database']);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($other))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success')
        ->and($execution->database_name)->toBe('other_database')
        ->and($execution->filename)->toEndWith('.dmp');
    $dump = $commands->first(fn (string $command) => str_contains($command, 'pg_dump'));
    expect($dump)->toContain('pg_dump --format=custom')->not->toContain('--encrypt --recipient');
    Notification::assertSentTo($this->team, BackupSuccess::class);
});

// Intentionally RED on c84: dump_all normalizes the database selector to "all".
// Another schedule must not use that normalization to dump the protected
// PostgreSQL resource in plaintext, regardless of its saved selector text.
it('refuses a full dump of the protected PostgreSQL resource from another schedule', function () {
    $other = g03AgeQualificationSchedule($this->database, $this->team, [
        'dump_all' => true,
        'databases_to_backup' => 'other_database',
    ]);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($other))->handle();

    expect($commands)->toBeEmpty()
        ->and(ScheduledDatabaseBackupExecution::where('status', 'success')->exists())->toBeFalse();
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->group('g03-scope-regression');

// Catches an over-broad fix that blocks full dumps for unrelated PG resources.
it('preserves a native full PostgreSQL dump for an unrelated resource', function () {
    $unrelated = create_standalone_postgresql($this->environment->id, $this->destination, [
        'postgres_db' => 'other_database',
        'status' => 'running:healthy',
    ]);
    $other = g03AgeQualificationSchedule($unrelated, $this->team, [
        'dump_all' => true,
        'databases_to_backup' => 'other_database',
    ]);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($other))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success')
        ->and($execution->scheduled_database_backup_id)->toBe($other->id)
        ->and($execution->database_name)->toBe('all')
        ->and($execution->filename)->toContain('/pg-dump-all-')->toEndWith('.gz')
        ->and($execution->size)->toBe(128)
        ->and($execution->finished_at)->not->toBeNull();
    $dump = $commands->first(fn (string $command) => str_contains($command, 'pg_dumpall'));
    expect($dump)->not->toBeNull();
    expect($dump)->not->toContain('--encrypt --recipient');
    Notification::assertSentTo($this->team, BackupSuccess::class);
    Notification::assertNotSentTo($this->team, BackupFailed::class);
});

// Identification must fail closed: a stale configured UUID must not silently
// permit a full dump merely because there is no target schedule to compare.
it('refuses a full PostgreSQL dump when the configured target schedule no longer exists', function () {
    putenv('MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID=g03-nonexistent-schedule');
    $other = g03AgeQualificationSchedule($this->database, $this->team, [
        'dump_all' => true,
        'databases_to_backup' => 'other_database',
    ]);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($other))->handle();

    expect($commands)->toBeEmpty()
        ->and(ScheduledDatabaseBackupExecution::where('status', 'success')->exists())->toBeFalse();
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->group('g03-scope-regression');

// Same schema name and possibly the same numeric morph ID are insufficient to
// identify the protected PG resource: an unrelated MySQL job remains native.
it('preserves an unrelated MySQL backup with the protected database name', function () {
    $mysql = create_standalone_mysql($this->environment->id, $this->destination, [
        'mysql_database' => 'mediapilot_factory',
        'status' => 'running:healthy',
    ]);
    $other = g03AgeQualificationSchedule($mysql, $this->team);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($other))->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success')
        ->and($execution->scheduled_database_backup_id)->toBe($other->id)
        ->and($execution->database_name)->toBe('mediapilot_factory')
        ->and($execution->filename)->toEndWith('.dmp');
    $dump = $commands->first(fn (string $command) => str_contains($command, 'mysqldump'));
    expect($dump)->not->toBeNull();
    expect($dump)->not->toContain('--encrypt --recipient');
    Notification::assertSentTo($this->team, BackupSuccess::class);
    Notification::assertNotSentTo($this->team, BackupFailed::class);
});

// Intentionally RED before the cleanup guard fix: a protected schema's name is
// not enough to exempt another engine's failed plaintext dump from cleanup.
it('removes the native partial file when an unrelated MySQL dump fails', function () {
    $mysql = create_standalone_mysql($this->environment->id, $this->destination, [
        'mysql_database' => 'mediapilot_factory',
        'status' => 'running:healthy',
    ]);
    $other = g03AgeQualificationSchedule($mysql, $this->team);
    $commands = g03AgeQualificationSsh('mysqldump', 1, 'G03 simulated unrelated MySQL dump failure');
    $job = new DatabaseBackupJob($other);

    $job->handle();

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('failed')
        ->and($execution->filename)->toBeNull()
        ->and($execution->message)->toContain('G03 simulated unrelated MySQL dump failure')
        ->and($job->backup_location)->toEndWith('.dmp');
    expect($commands->contains(fn (string $command) => str_contains($command, 'rm -f '.escapeshellarg($job->backup_location))))->toBeTrue();
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->group('g03-scope-regression');

// Catches loss of serialized run identity / model reload or delivery integration.
// Sync queue + PHP serialization are real here; this is not a Redis worker test.
it('executes a serialized protected job through the sync queue and completes its delivery once', function () {
    $occurrence = ScheduledJobDelivery::create([
        'schedule_key' => 'scheduled-backup:'.$this->backup->id,
        'scheduled_for' => now()->startOfMinute(),
        'job_type' => 'database-backup',
        'resource_id' => $this->backup->id,
        'status' => 'enqueued',
        'enqueued_at' => now(),
    ]);
    $job = new DatabaseBackupJob($this->backup, $occurrence->uuid);
    $copy = unserialize(serialize($job));
    $commands = g03AgeQualificationSsh();

    dispatch_sync($copy);

    $execution = ScheduledDatabaseBackupExecution::query()->sole();
    expect($execution->status)->toBe('success')
        ->and($execution->uuid)->toStartWith($job->executionUuidPrefix)
        ->and($execution->filename)->toEndWith('.dmp.age')
        ->and(ScheduledJobDelivery::whereKey($occurrence->id)->exists())->toBeFalse()
        ->and($commands->filter(fn (string $command) => str_contains($command, 'pg_dump')))->toHaveCount(1);
    expect(Notification::sent($this->team, BackupSuccess::class))->toHaveCount(1);
});

// Intentionally RED on c84: the configured schedule must not silently switch to
// an unencrypted engine. Do not skip or weaken this assertion to green the run.
it('refuses a target schedule changed to MySQL before any plaintext dump', function () {
    $mysql = create_standalone_mysql($this->environment->id, $this->destination, [
        'mysql_database' => 'mediapilot_factory',
        'status' => 'running:healthy',
    ]);
    $this->backup->update(['database_id' => $mysql->id, 'database_type' => $mysql->getMorphClass()]);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($this->backup->fresh()))->handle();

    expect($commands->filter(fn (string $command) => str_contains($command, 'mysqldump')))->toBeEmpty();
    expect(ScheduledDatabaseBackupExecution::where('status', 'success')->exists())->toBeFalse();
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->group('g03-scope-regression');

it('refuses a target schedule changed to MariaDB before any plaintext dump', function () {
    $mariadb = create_standalone_mariadb($this->environment->id, $this->destination, [
        'mariadb_database' => 'mediapilot_factory',
        'status' => 'running:healthy',
    ]);
    $this->backup->update(['database_id' => $mariadb->id, 'database_type' => $mariadb->getMorphClass()]);
    $commands = g03AgeQualificationSsh();

    (new DatabaseBackupJob($this->backup->fresh()))->handle();

    expect($commands->filter(fn (string $command) => str_contains($command, 'mariadb-dump')))->toBeEmpty();
    expect(ScheduledDatabaseBackupExecution::where('status', 'success')->exists())->toBeFalse();
    Notification::assertSentTo($this->team, BackupFailed::class);
    Notification::assertNotSentTo($this->team, BackupSuccess::class);
})->group('g03-scope-regression');
