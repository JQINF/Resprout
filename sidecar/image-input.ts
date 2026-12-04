import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { fitImages } from '@earendil-works/pi-durable/images/fit';
import { createNodePiImages } from '@earendil-works/pi-durable/images/pi-images/node';
import { imageLimits } from '@earendil-works/pi-durable/tools';
import type { ImageLimits, ImageProcessor } from '@earendil-works/pi-durable/tools';
import { createProviderModels } from './model-stream.ts';
import type { ProviderConfig } from './provider-store.ts';

const MAX_IMAGE_BASE64_LENGTH = 2_900_000;
const MAX_TOTAL_IMAGE_BASE64_LENGTH = 8_500_000;

interface MessageContent {
  content: string | (TextContent | ImageContent)[];
}

export interface PrepareImagesOptions {
  processor?: ImageProcessor;
  limits?: ImageLimits;
}

let defaultProcessor: Promise<ImageProcessor> | undefined;

function processor(): Promise<ImageProcessor> {
  defaultProcessor ??= createNodePiImages({ worker: true });
  return defaultProcessor;
}

export async function prepareMessagesForModel<T extends MessageContent>(
  messages: readonly T[],
  provider: ProviderConfig,
  modelId: string,
  options: PrepareImagesOptions = {},
): Promise<T[]> {
  if (!messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === 'image'))) {
    return [...messages];
  }
  const models = createProviderModels(provider, modelId);
  const model = models.getModel(provider.kind === 'deepseek' ? 'deepseek' : provider.id, modelId);
  const limits = options.limits ?? imageLimits(model);
  const imageCount = messages.reduce((total, message) => total + (typeof message.content === 'string'
    ? 0
    : message.content.filter(block => block.type === 'image').length), 0);
  const perImageLimit = Math.min(limits.maxBytes, MAX_IMAGE_BASE64_LENGTH, Math.floor(MAX_TOTAL_IMAGE_BASE64_LENGTH / imageCount));
  const cappedLimits = { ...limits, maxBytes: perImageLimit };
  const imageProcessor = options.processor ?? await processor();
  const prepared: T[] = [];
  for (const message of messages) {
    if (typeof message.content === 'string' || !message.content.some(block => block.type === 'image')) {
      prepared.push(message);
      continue;
    }
    const originalCount = message.content.filter(block => block.type === 'image').length;
    const result = await fitImages(message.content, cappedLimits, imageProcessor);
    if (result.kind === 'unchanged') {
      prepared.push(message);
      continue;
    }
    const fittedCount = result.content.filter(block => block.type === 'image').length;
    if (fittedCount !== originalCount) {
      throw new Error('有图片无法解码或压缩到模型允许的大小，未发送任何图片，请更换后重试');
    }
    const content: (TextContent | ImageContent)[] = [...result.content];
    if (result.notes.length) content.push({ type: 'text', text: result.notes.join('\n') });
    prepared.push({ ...message, content });
  }
  return prepared;
}
