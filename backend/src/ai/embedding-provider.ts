import fs from 'node:fs';
import path from 'node:path';
import { env, pipeline } from '@huggingface/transformers';

const DATA_DIR = process.env.CHATBOX_DATA_DIR || 'C:\\chatbox-data';
const MODELS_DIR = path.join(DATA_DIR, 'models');

// Configure Transformers.js to cache models ONLY in C:\chatbox-data\models (outside OneDrive, G2-3)
fs.mkdirSync(MODELS_DIR, { recursive: true });
env.cacheDir = MODELS_DIR;
env.allowLocalModels = true;

export type SupportedEmbeddingModel =
  | 'Xenova/paraphrase-multilingual-MiniLM-L12-v2'
  | 'Xenova/multilingual-e5-small';

export interface EmbeddingProvider {
  readonly modelId: string;
  init(): Promise<void>;
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
}

/**
 * Internal AI Interface for local CPU embeddings (G1-5 & G3-2).
 * Uses ONNX Runtime CPU quantized (q8 / int8) models so no GPU is assumed or needed.
 */
export class LocalOnnxEmbeddingProvider implements EmbeddingProvider {
  public readonly modelId: SupportedEmbeddingModel;
  private extractor: any = null;
  private readonly needsQueryPrefix: boolean;

  constructor(modelId: SupportedEmbeddingModel) {
    this.modelId = modelId;
    // multilingual-e5-small expects "query: " prefix for symmetric sentence/intent matching (G3-2)
    this.needsQueryPrefix = modelId.includes('e5-');
  }

  async init(): Promise<void> {
    if (this.extractor) return;
    this.extractor = await pipeline('feature-extraction', this.modelId, {
      dtype: 'q8',
    });
  }

  private formatInput(text: string): string {
    return this.needsQueryPrefix ? `query: ${text}` : text;
  }

  async embed(text: string): Promise<Float32Array> {
    await this.init();
    const out = await this.extractor(this.formatInput(text), {
      pooling: 'mean',
      normalize: true,
    });
    return Float32Array.from(out.data as Float32Array);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    await this.init();
    const results: Float32Array[] = [];
    for (const t of texts) {
      results.push(await this.embed(t));
    }
    return results;
  }
}
