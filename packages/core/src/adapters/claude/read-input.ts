import { join } from 'node:path';
import { DetectionPipeline } from '../../detector.js';
import { loadConfig } from '../../config.js';

let stdin: Promise<string> | undefined;

/** Parses the hook's stdin JSON, or null if there is none. */
export async function readHookInput<T>(): Promise<T | null> {
  const input = await (stdin ??= readStdin());
  if (!input) return null;
  try {
    return JSON.parse(input) as T;
  } catch {
    return null;
  }
}

export async function hookPipeline(): Promise<DetectionPipeline> {
  const projectRoot = process.cwd();
  const config = await loadConfig(projectRoot);
  return new DetectionPipeline(projectRoot, join(projectRoot, config.telemetryDir), config.detection);
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    let resolved = false;
    const done = () => { if (!resolved) { resolved = true; resolve(data); } };
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', done);
    setTimeout(done, 1000);
  });
}
