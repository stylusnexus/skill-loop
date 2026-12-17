import { homedir } from 'node:os';
import { readHookInput } from './read-input.js';
import { recordFromHook } from '../../usage.js';

// Installed user-wide, so skill use is counted in every project. Prints nothing.
export async function usageHook(): Promise<void> {
  const input = await readHookInput<Parameters<typeof recordFromHook>[1]>();
  if (input) await recordFromHook(homedir(), input);
}
