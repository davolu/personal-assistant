import path from "node:path";
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

export const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";

let extractor: FeatureExtractionPipeline | null = null;
let chain: Promise<unknown> = Promise.resolve();

/** Mean-pooled MiniLM vectors, on CPU. One run at a time, so two requests cannot share the model. */
export function embedTexts(texts: string[]): Promise<number[][]> {
  const run = chain.then(() => embedNow(texts));
  chain = run.then(() => undefined, () => undefined);
  return run;
}

async function embedNow(texts: string[]): Promise<number[][]> {
  if (!extractor) {
    // The model ships with the app. A serverless disk cannot download it on the first request.
    env.localModelPath = process.env.MINILM_DIR || path.join(process.cwd(), "models/minilm");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.useFSCache = false;
    env.useBrowserCache = false;
    // The pipeline overload union is too large for TypeScript to name.
    // @ts-expect-error TS2590
    extractor = await pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" });
  }
  const vectors: number[][] = [];
  for (const text of texts) {
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 1800);
    const output = await extractor(clean || "empty", { pooling: "mean", normalize: true });
    vectors.push(Array.from(output.data as Float32Array, (value) => Math.round(value * 10000) / 10000));
  }
  return vectors;
}
