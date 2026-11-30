declare module 'occt-import-js' {
  type Assembly = { name: string; meshes: number[]; children: Assembly[] };
  type Mesh = {
    name: string;
    color?: [number, number, number];
    brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
    attributes: { position: { array: number[] }; normal?: { array: number[] } };
    index: { array: number[] };
  };
  export interface StepResult { success: boolean; root: Assembly; meshes: Mesh[] }
  export default function initialize(options: { wasmBinary: Uint8Array }): Promise<{
    ReadStepFile(data: Uint8Array, options: null): StepResult;
  }>;
}
