import type { SettingsSection } from './settings-workspace';

export type DocSection = {
  title: string;
  paragraphs?: readonly string[];
  steps?: readonly string[];
  terms?: readonly (readonly [string, string])[];
};

export type DocArticle = {
  id: string;
  title: string;
  summary: string;
  keywords?: string;
  sections: readonly DocSection[];
  related?: readonly string[];
  portKind?: string;
  action?: SettingsSection | 'logs' | 'agents';
};

export type DocChapter = {
  id: string;
  title: string;
  summary: string;
  group: 'Guide' | 'Reference' | 'Application';
  articles: readonly DocArticle[];
};
