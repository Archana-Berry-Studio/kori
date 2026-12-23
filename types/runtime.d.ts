// Type declarations for the zero-dependency kori-runtime package entry.
export interface KoriToken<T> {
  readonly __kori: true;
  readonly kind: string;
  readonly bytes: number;
  readonly default: T;
  coerce(v: unknown): T;
}

export interface KoriStruct<T = any> {
  new (init?: Partial<T>): T;
  readonly __kori_struct: true;
  readonly fields: ReadonlyArray<{ key: string; type: any; readonly?: boolean }>;
  readonly keys: ReadonlyArray<string>;
  readonly schema: Record<string, any>;
  readonly bytes: number;
  from(v: unknown): T;
}

export type KoriField = KoriToken<any> | KoriStruct<any> | string;
export type KoriValue<S> =
  S extends KoriToken<infer T> ? T :
  S extends KoriStruct<infer T> ? T :
  any;
export type KoriInstance<S extends Record<string, any>> = {
  [K in keyof S]: KoriValue<S[K]>;
};

// Runtime values (tokens) — import them when writing runtime struct schemas.
export declare const i8: KoriToken<number>;
export declare const i16: KoriToken<number>;
export declare const i32: KoriToken<number>;
export declare const u8: KoriToken<number>;
export declare const u16: KoriToken<number>;
export declare const u32: KoriToken<number>;
export declare const f32: KoriToken<number>;
export declare const f64: KoriToken<number>;
export declare const bool: KoriToken<boolean>;
export declare const char: KoriToken<number>;
export declare const str: KoriToken<string>;
export declare const dyn: KoriToken<unknown>;
/** Mark a struct field as read-only (non-writable at runtime). */
export declare function ro<T>(token: KoriToken<T>): KoriToken<T>;
/** Escape hatch type: values annotated KoriDynamic<T> are not sealed/converted. */
export type KoriDynamic<T = unknown> = T;

// Kori-TS type aliases (same names as runtime tokens, usable in annotations).
export type i8 = number;
export type i16 = number;
export type i32 = number;
export type u8 = number;
export type u16 = number;
export type u32 = number;
export type f32 = number;
export type f64 = number;
export type bool = boolean;
export type char = number;
export type str = string;
export type dyn = unknown;

export declare function struct<S extends Record<string, KoriField>>(
  schema: S
): KoriStruct<KoriInstance<S>>;

export declare function seal<T extends object>(
  obj: T,
  schema?: Record<string, KoriField>
): T;

export declare function softSeal<T extends object>(
  obj: T,
  schema?: Record<string, KoriField>,
  policy?: "warn" | "silent" | "throw"
): T;

export declare class FixedArray<T = any, N extends number = number> {
  constructor(schema: KoriStruct<T> | KoriToken<T>, n: N);
  readonly length: N;
  [index: number]: T;
  readonly columns: Record<string, any>;
  readonly data?: any;
  readonly [column: string]: any;
}

export interface FixedStringInstance {
  readonly capacity: number;
  readonly length: number;
  readonly buffer: Uint8Array;
  set(value: string): FixedStringInstance;
  get(): string;
  toString(): string;
  valueOf(): string;
}

export declare function FixedString(n: number): FixedStringInstance;

export declare function traceObject<T extends object>(obj: T, sink: any, path: string): T;
export declare function traceArray<T extends any[]>(arr: T, sink: any, path: string): T;
export declare function createTraceSink(): any;

/** Frozen enum object with TS-compatible numeric reverse mapping. */
export declare function defineEnum<T extends Record<string, string | number>>(
  values: T
): Readonly<T & Record<string, string | number>>;

export declare const KORI_VERSION: string;
