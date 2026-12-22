import { angularCliRunner } from './angularCli/index.ts';
import { gradleSpringBootRunner } from './gradleSpringBoot/index.ts';
import type { ServiceRunner } from './types.ts';

/** Checked in order; the first runner that recognises a folder owns it. Add new runners here. */
export const runners: ServiceRunner[] = [gradleSpringBootRunner(), angularCliRunner()];
