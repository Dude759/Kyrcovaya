// Pure interpreter for a repository-owned, hash-verified sklearn tree export.
// Float32 conversion occurs AFTER the train-only median imputer, as in sklearn.
export type Forest = {
  format: string;
  modelVersion: string;
  originalModelSha256: string;
  features: string[];
  imputer: number[];
  inputDtype: string;
  trees: {
    left: number[];
    right: number[];
    feature: number[];
    threshold: number[];
    value: number[];
  }[];
};
export function predictForest(
  model: Forest,
  rows: (number | null)[][],
): number[] {
  return rows.map((row) => {
    if (row.length !== model.features.length)
      throw new Error("Feature count mismatch");
    const x = row.map((v, i) => Math.fround(v === null ? model.imputer[i] : v));
    if (x.some((v) => !Number.isFinite(v)))
      throw new Error("Nonfinite model input");
    let sum = 0;
    for (const tree of model.trees) {
      let n = 0;
      while (tree.left[n] !== -1)
        n =
          x[tree.feature[n]] <= tree.threshold[n]
            ? tree.left[n]
            : tree.right[n];
      sum += tree.value[n];
    }
    const value = sum / model.trees.length;
    if (!Number.isFinite(value) || value < 0)
      throw new Error("Invalid model result");
    return value;
  });
}
