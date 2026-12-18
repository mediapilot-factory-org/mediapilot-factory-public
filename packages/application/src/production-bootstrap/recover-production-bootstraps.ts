import {
  BootstrapPreS11Production,
} from "./bootstrap-pre-s11-production.js";

import type {
  ProductionBootstrapRepository,
} from "./production-bootstrap.repository.js";
import type {
  ProductionAdmissionGate,
} from "../production-admission/production-admission.js";

export interface RecoverProductionBootstrapsInput {
  readonly batchSize: number;
}

export interface ProductionBootstrapRecoveryFailure {
  readonly kickoffReceiptId: string;
  readonly error: unknown;
}

export interface RecoverProductionBootstrapsResult {
  readonly selectedCount: number;
  readonly bootstrappedCount: number;
  readonly failures:
    readonly ProductionBootstrapRecoveryFailure[];
}

export class RecoverProductionBootstraps {
  private readonly bootstrap:
    BootstrapPreS11Production;

  public constructor(
    private readonly repository:
      ProductionBootstrapRepository,
    admission: ProductionAdmissionGate,
  ) {
    this.bootstrap =
      new BootstrapPreS11Production(repository, admission);
  }

  public async execute(
    input: RecoverProductionBootstrapsInput,
  ): Promise<RecoverProductionBootstrapsResult> {
    if (
      !Number.isSafeInteger(input.batchSize) ||
      input.batchSize < 1 ||
      input.batchSize > 1000
    ) {
      throw new Error(
        "batchSize must be an integer between 1 and 1000",
      );
    }

    const receiptIds =
      await this.repository.listPendingReceiptIds(input);
    const failures:
      ProductionBootstrapRecoveryFailure[] = [];
    let bootstrappedCount = 0;

    for (const kickoffReceiptId of receiptIds) {
      try {
        await this.bootstrap.execute({ kickoffReceiptId });
        bootstrappedCount += 1;
      } catch (error) {
        failures.push({ kickoffReceiptId, error });
      }
    }

    return {
      selectedCount: receiptIds.length,
      bootstrappedCount,
      failures,
    };
  }
}
