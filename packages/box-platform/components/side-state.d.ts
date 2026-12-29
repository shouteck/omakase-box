export declare const RAIL: Record<string, string>;
export declare const DUE: string[];
export declare const ENDED: Record<string, string>;
export declare const MARKED: string[];
export declare function sideState(view: any, b: any, amount: number, state: string): { kind: string; label?: string; sub?: string };
export declare function chipFor(kind: string): { text: string; tone: string } | null;
