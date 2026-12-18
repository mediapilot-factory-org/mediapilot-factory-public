import { Readable } from "node:stream";

import {
  createProductionObjectStoragePutIfAbsentRequest,
  type ObjectStorage,
  type ObjectStoragePutIfAbsentRequest,
  type ObjectStoragePutIfAbsentResult,
  type ProductionObjectStorage,
} from "./object-storage.js";

/**
 * The existing AudioMaster use case is deliberately byte-bounded. This bridge
 * sends those verified bytes through the S10BIS-010 streaming production port
 * without introducing another storage authority.
 */
export class ProductionObjectStorageByteAdapter
  implements ObjectStorage {
  public constructor(
    private readonly productionStorage:
      Pick<ProductionObjectStorage, "head" | "putIfAbsent">,
  ) {}

  public head(
    objectKey: string,
  ): ReturnType<ObjectStorage["head"]> {
    return this.productionStorage.head(objectKey);
  }

  public putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    return this.productionStorage.putIfAbsent(
      createProductionObjectStoragePutIfAbsentRequest({
        objectKey: request.objectKey,
        body: Readable.from([Buffer.from(request.bytes)]),
        mimeType: request.mimeType,
        sizeBytes: request.bytes.byteLength,
        sha256: request.sha256,
        metadata: request.metadata,
      }),
    );
  }
}
