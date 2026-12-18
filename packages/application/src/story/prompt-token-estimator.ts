export interface PromptTokenEstimateInput {
  readonly systemInstruction: string;
  readonly developerInstruction: string | null;
  readonly userInstruction: string;
}

export interface PromptTokenEstimator {
  estimate(input: PromptTokenEstimateInput): number;
}

export class ConservativeUtf8TokenEstimator
  implements PromptTokenEstimator {
  public estimate(input: PromptTokenEstimateInput): number {
    const instructions = [
      input.systemInstruction,
      ...(input.developerInstruction === null
        ? []
        : [input.developerInstruction]),
      input.userInstruction,
    ];

    return instructions.reduce(
      (total, instruction) =>
        total + Buffer.byteLength(instruction, "utf8"),
      0,
    );
  }
}
