// Main Kori type entry — re-exports runtime types plus transform API types.
export * from "./runtime.js";

export type KoriLevel = "off" | "observe" | "seal" | "typed" | "frozen";
export type KoriEmit = "js" | "ts";
export type KoriTarget = "node" | "bun" | "universal";
export type KoriFormat = "ts" | "js" | "kori-ts" | "kori-js";

export interface KoriDiagnostic {
  code: string;
  severity: "warning" | "error";
  message: string;
  file?: string;
  line?: number;
  column?: number;
  help?: string;
}

export interface KoriTransformOptions {
  filename?: string;
  format?: KoriFormat | "auto";
  emit?: KoriEmit;
  level?: KoriLevel | 0 | 1 | 2 | 3 | 4 | "auto";
  target?: KoriTarget;
  runtimeImport?: string;
  strict?: boolean;
  sourcemap?: boolean;
  config?: KoriConfig;
  spillPolicy?: "seal" | "soft" | "dynamic";
  /** @internal */
  _analysis?: boolean;
}

export interface KoriAnalysis {
  format: KoriFormat;
  mode: KoriLevel;
  level: number;
  structs: Array<{ name: string; fields: Array<{ name: string; token: string; readonly?: boolean }> }>;
  fixedArrays: Array<{ name: string; element: string; size?: string; line?: number }>;
  enums: Array<{ name: string; kind: "numeric" | "string" | "mixed"; members: Array<{ key: string; value: string | number }> }>;
  sealedObjects: number;
  structObjects: number;
  diagnostics: KoriDiagnostic[];
}

export interface KoriTransformResult {
  code: string;
  map: any;
  analysis: KoriAnalysis;
  diagnostics: KoriDiagnostic[];
  warnings: KoriDiagnostic[];
}

export interface KoriConfig {
  mode?: KoriLevel | "adaptive";
  include?: string[];
  exclude?: string[];
  rules?: Array<{ match: string; mode: KoriLevel; strict?: boolean }>;
  inference?: {
    minArraySize?: number;
    requireMonomorphic?: boolean;
    spillPolicy?: "seal" | "soft" | "dynamic";
  };
  escapeHatches?: { allowAny?: boolean; allowEval?: boolean; allowDynamicAssign?: string };
  output?: {
    emit?: KoriEmit | "auto";
    target?: KoriTarget;
    runtimeImport?: string;
    outdir?: string;
    sourcemap?: boolean;
  };
}

export declare function transform(source: string, options?: KoriTransformOptions): KoriTransformResult;
export declare function convert(source: string, options?: KoriTransformOptions): KoriTransformResult;
export declare function analyzeKori(source: string, options?: KoriTransformOptions): KoriAnalysis;
export declare function checkKori(source: string, options?: KoriTransformOptions): { diagnostics: KoriDiagnostic[]; analysis: KoriAnalysis; ok: boolean };
export declare function detectFormat(filename: string, source: string): KoriFormat;
export declare function formatDiagnostics(diagnostics: KoriDiagnostic[], filename?: string): string;

export declare class KoriError extends Error {
  diagnostics: KoriDiagnostic[];
  code?: string;
  line?: number;
  column?: number;
}

export declare const version: string;
