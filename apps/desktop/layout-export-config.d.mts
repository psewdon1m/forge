export const layoutImageFormats: Readonly<Record<LayoutImageFormat, string>>;
export const layoutJobLimit: number;
export type LayoutImageFormat = 'svg' | 'pdf' | 'png' | 'jpeg' | 'webp' | 'tiff';
export type LayoutExportJob = {
  id: string; name: string; kind: 'images' | 'presentation' | 'layout-data'; active: boolean;
  folder: string; format: LayoutImageFormat; frameIds: string[]; pdfName: string; resolution?: 'original' | 'screen';
};
export type LayoutExportRequest = { mode: 'svg' } | { mode: 'jobs'; jobId?: string } |
  { mode: 'quick'; folder: string; format: LayoutImageFormat; frameIds?: string[] };
export function readLayoutJobs(value: unknown): LayoutExportJob[];
export function validLayoutExport(value: unknown): value is LayoutExportRequest;
