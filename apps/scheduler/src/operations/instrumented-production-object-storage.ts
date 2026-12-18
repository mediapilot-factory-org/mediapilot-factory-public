import type {
  ObjectStorageHeadResult,
  ObjectStorageObject,
  ObjectStoragePutIfAbsentResult,
  ProductionObjectStorage,
  ProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";
import type { Readable } from "node:stream";

import type {
  RuntimeMetrics,
  RuntimeStorageOperation,
} from "./runtime-metrics.js";

export class InstrumentedProductionObjectStorage
  implements ProductionObjectStorage {
  public constructor(
    private readonly storage: ProductionObjectStorage,
    private readonly metrics: RuntimeMetrics,
  ) {}

  public async putIfAbsent(
    request: ProductionObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    const result = await this.observe(
      "put",
      async () => this.storage.putIfAbsent(request),
    );
    this.metrics.recordStorageRequest(
      "put",
      "success",
      result.outcome === "CREATED" ? result.object.sizeBytes : 0,
    );
    return result;
  }

  public async head(objectKey: string): Promise<ObjectStorageHeadResult> {
    return await this.observe("head", async () => this.storage.head(objectKey));
  }

  public async download(objectKey: string): Promise<Readable> {
    return await this.observe(
      "download",
      async () => this.storage.download(objectKey),
    );
  }

  public async verifyObject(
    expected: Readonly<{
      readonly objectKey: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly artifactId: string;
      readonly generationKey: string;
    }>,
  ): Promise<ObjectStorageObject> {
    return await this.observe(
      "verify",
      async () => this.storage.verifyObject(expected),
    );
  }

  public async delete(objectKey: string): Promise<void> {
    await this.observe("delete", async () => this.storage.delete(objectKey));
  }

  private async observe<T>(
    operation: RuntimeStorageOperation,
    effect: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await effect();
      if (operation !== "put") {
        this.metrics.recordStorageRequest(operation, "success");
      }
      return result;
    }
    catch (error) {
      this.metrics.recordStorageRequest(operation, "error");
      throw error;
    }
  }
}
