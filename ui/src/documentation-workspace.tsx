import { useLayoutEffect, useRef, useState } from 'react';
import { Archive, ArrowDownLeft, ArrowRight, ArrowUpRight, BookOpen, Boxes, ChevronRight, CircleHelp, FileText, Gauge, GitBranch,
  Grid2X2, Link2, Network, Search, SlidersHorizontal, X, Zap, type LucideIcon } from 'lucide-react';
import { dataPorts, type Port } from './data-links';
import { applicationChapters } from './documentation-application';
import { guide } from './documentation-guide';
import { agentChapter } from './agent-guide';
import { nodeChapters } from './documentation-nodes';
import type { DocArticle, DocChapter, DocSection } from './documentation-types';
import './documentation-workspace.css';

const chapters = [...guide, agentChapter, ...nodeChapters, ...applicationChapters];
const icons: Record<string, LucideIcon> = {
  agents: Network, 'getting-started': BookOpen, canvases: Grid2X2, files: FileText, connections: Link2, workflows: Zap,
  'collection-nodes': Boxes, 'analysis-nodes': Gauge, 'automation-nodes': Zap, 'research-nodes': GitBranch,
  'pipeline-reference': Network, 'settings-help': SlidersHorizontal, recovery: Archive,
};
const groups: DocChapter['group'][] = ['Guide', 'Reference', 'Application'];
const articleMap = new Map(chapters.flatMap(chapter => chapter.articles.map(article => [article.id, { chapter, article }] as const)));
const sectionId = (i: number) => 'doc-section-' + i;

function articleTopics(article: DocArticle) {
  return [
    ...(article.portKind ? [{ id: 'doc-ports', title: 'Ports on Space' }] : []),
    ...article.sections.map((item, i) => ({ id: sectionId(i), title: item.title })),
    ...(article.related?.length ? [{ id: 'doc-related', title: 'Related topics' }] : []),
  ];
}

export function documentationPath(page: string, anchor?: string) {
  const entry = articleMap.get(page);
  const chapter = entry?.chapter ?? chapters.find(item => item.id === page) ?? chapters[0];
  const article = entry?.article;
  const topics = article ? articleTopics(article) : [];
  return { chapter, article, topics, topic: topics.find(item => item.id === anchor), chapters };
}

function displayPorts(kind: string): { inputs: Port[]; outputs: Port[] } {
  if (kind === 'asset') {
    const outputs = (['png', 'txt', 'csv'] as const).flatMap(format => dataPorts('asset', format).outputs);
    return { inputs: [], outputs: outputs.slice(0, 1).map(first => ({
      ...first, types: [...new Set(outputs.flatMap(port => port.types))], description: 'The format and target determine what the File port can supply.',
    })) };
  }
  return dataPorts(kind, kind === 'simpleEditor' ? 'mp4' : undefined);
}

function portLabel(port: Port) {
  return port.label || port.id[0].toUpperCase() + port.id.slice(1);
}

function sectionText(section: DocSection) {
  return [section.title, ...(section.paragraphs ?? []), ...(section.steps ?? []), ...(section.terms?.flat() ?? [])];
}

const searchIndex = [...articleMap.values()].map(({ chapter, article }) => {
  const ports = article.portKind && displayPorts(article.portKind);
  const names = ports ? [...ports.inputs, ...ports.outputs].flatMap(port => [portLabel(port), ...port.types]) : [];
  const terms = article.sections.flatMap(section => section.terms?.map(([term]) => term) ?? []);
  return {
    chapter, article,
    title: article.title.toLowerCase(),
    summary: [article.summary, article.keywords, ...names].join(' ').toLowerCase(),
    terms: terms.flatMap(term => term.toLowerCase().split(' / ')),
    sections: article.sections.map(sectionText).map(lines => lines.join(' ').toLowerCase()),
  };
});

function searchArticles(query: string) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return undefined;
  const exactTerm = query.trim().toLowerCase();
  const results = searchIndex.flatMap(entry => {
    const searchable = [entry.title, entry.summary, entry.chapter.title.toLowerCase(), ...entry.sections].join(' ');
    if (!words.every(word => searchable.includes(word))) return [];
    const rank = words.reduce((score, word) => score + (entry.title.includes(word) ? 6 : entry.summary.includes(word) ? 2 : 0),
      entry.terms.includes(exactTerm) ? 10 : 0);
    const section = rank < words.length * 2 ? entry.sections.findIndex(value => words.every(word => value.includes(word))) : -1;
    return [{ chapter: entry.chapter, article: entry.article, rank, section }];
  });
  return results.sort((a, b) => b.rank - a.rank || a.article.title.localeCompare(b.article.title));
}

export function DocumentationSection({ section, index }: { section: DocSection; index: number }) {
  return <section className="documentation-section" aria-labelledby={sectionId(index)}>
    <h3 id={sectionId(index)} tabIndex={-1}>{section.title}</h3>
    {section.paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
    {section.steps && <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>}
    {section.terms && <dl className="documentation-terms">{section.terms.map(([term, detail]) => <div key={term}>
      <dt>{term}</dt><dd>{detail}</dd>
    </div>)}</dl>}
  </section>;
}

export function DocumentationOutline({ topics, onSelect }: {
  topics: { id: string; title: string }[];
  onSelect: (id: string) => void;
}) {
  return <aside className="documentation-outline"><nav aria-label="On this page">
    <h3>On this page</h3>
    {topics.map(topic => <button type="button" onClick={() => onSelect(topic.id)} key={topic.id}>{topic.title}</button>)}
  </nav></aside>;
}

function NodePorts({ kind }: { kind: string }) {
  const ports = displayPorts(kind);
  const junction = kind === 'junction';
  if (!junction && !ports.inputs.length && !ports.outputs.length) return null;
  return <section className="documentation-section" aria-labelledby="doc-ports">
    <h3 id="doc-ports" tabIndex={-1}>Ports on Space</h3>
    <div className="documentation-ports">
      {(['inputs', 'outputs'] as const).map(direction => {
        const incoming = direction === 'inputs';
        const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
        return <div key={direction}>
          <h4><Icon size={15} aria-hidden />{incoming ? 'Inputs' : 'Outputs'}</h4>
          {junction ? <dl><div><dt>{incoming ? 'Input' : 'Output'}</dt><dd>Type of the routed wire</dd></div></dl>
            : ports[direction].length ? <dl>{ports[direction].map(port => <div key={port.id}>
              <dt><span>{port.id === 'out' && kind === 'pool' ? 'Dynamic output' : portLabel(port)}</span>
                {port.required && <small>Required</small>}</dt>
              <dd>{kind === 'pool' && port.id === 'out' ? 'Type selected by each destination' : port.types.join(' / ')}</dd>
              {port.description && <dd>{port.description}</dd>}
            </div>)}</dl> : <p>None</p>}
        </div>;
      })}
    </div>
  </section>;
}

type Props = {
  page: string;
  anchor?: string;
  onPage: (page: string, anchor?: string) => void;
  query: string; onSearch: (query: string) => void;
  onAction: (action: NonNullable<DocArticle['action']>) => void;
};

export function DocumentationWorkspace({ page, anchor, onPage, onAction, query, onSearch: setQuery }: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusNext = useRef<string | null>(undefined);
  const { chapter, article, topics } = documentationPath(page, anchor);
  const action = chapter === agentChapter ? 'agents' : article?.action;
  const Icon = icons[chapter.id] ?? CircleHelp;
  const results = searchArticles(query);
  useLayoutEffect(() => {
    const focus = focusNext.current;
    focusNext.current = undefined;
    if (scroll.current) scroll.current.scrollTop = 0;
    if (anchor) jump(anchor);
    else if (focus === null) heading.current?.focus({ preventScroll: true });
  }, [page, anchor, results !== undefined]);

  function jump(anchor: string) {
    if (!scroll.current) return;
    const target = scroll.current.querySelector<HTMLElement>('#' + anchor);
    if (!target) return;
    const top = target.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top + scroll.current.scrollTop;
    scroll.current.scrollTo({ top: top - 18 });
    target.focus({ preventScroll: true });
  }

  function open(next: string, target?: string) {
    if (next === page && target === anchor && results === undefined) {
      if (target) jump(target);
      else { scroll.current?.scrollTo({ top: 0 }); heading.current?.focus({ preventScroll: true }); }
      return;
    }
    focusNext.current = target ?? null;
    setQuery('');
    onPage(next, target);
  }

  function openResult(result: NonNullable<typeof results>[number]) {
    open(result.article.id, result.section >= 0 ? sectionId(result.section) : undefined);
  }

  return <main className="documentation-workspace" onKeyDown={event => {
    if (event.key.toLowerCase() === 'f' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      search.current?.focus();
      search.current?.select();
    }
  }}>
    <aside className="documentation-sidebar">
      <h1>Documentation</h1>
      <div className="documentation-search">
        <Search size={16} aria-hidden />
        <input ref={search} type="text" role="searchbox" aria-label="Search documentation" placeholder="Search documentation"
          value={query} onChange={event => setQuery(event.currentTarget.value)} onKeyDown={event => {
            if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
            if (event.key === 'Enter' && results?.[0]) openResult(results[0]);
          }} />
        {query && <button type="button" aria-label="Clear documentation search" onClick={() => { setQuery(''); search.current?.focus(); }}>
          <X size={15} aria-hidden />
        </button>}
      </div>
      <select className="documentation-mobile" aria-label="Documentation section" value={chapter.id}
        onChange={event => open(event.currentTarget.value)}>
        {groups.map(group => <optgroup label={group} key={group}>{chapters.filter(item => item.group === group)
          .map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</optgroup>)}
      </select>
      <nav aria-label="Documentation sections">
        {groups.map(group => <div className="documentation-nav-group" key={group}>
          <h2>{group}</h2>
          {chapters.filter(item => item.group === group).map(item => {
            const ChapterIcon = icons[item.id];
            return <button type="button" aria-current={!results && chapter.id === item.id ? 'page' : undefined}
              key={item.id} onClick={() => open(item.id)}>
              <ChapterIcon size={16} aria-hidden />{item.title}
            </button>;
          })}
        </div>)}
      </nav>
    </aside>
    <div className="documentation-scroll" ref={scroll}>
      {results ? <article className="documentation-article documentation-index">
        <header className="documentation-header"><div className="documentation-title">
          <Search size={23} aria-hidden /><h2 ref={heading} tabIndex={-1}>Search results</h2>
        </div></header>
        {results.length ? <ul className="documentation-list" aria-label="Matching topics">
          {results.map(result => <li key={result.article.id}>
            <button type="button" onClick={() => openResult(result)}>
              <span><small>{result.chapter.title}</small><strong>{result.article.title}</strong>
                <span>{result.section >= 0 ? result.article.sections[result.section].title + ' · ' : ''}{result.article.summary}</span></span>
              <ArrowRight size={17} aria-hidden />
            </button>
          </li>)}
        </ul> : <p role="status">No documentation matches “{query.trim()}”.</p>}
      </article> : <div className="documentation-reader">
        <article className="documentation-article">
          <header className="documentation-header">
            {article && <nav className="documentation-breadcrumb" aria-label="Documentation location">
              <button type="button" onClick={() => open(chapter.id)}>{chapter.title}</button><ChevronRight size={13} aria-hidden />
              <span aria-current="page">{article.title}</span>
            </nav>}
            <div className="documentation-title"><Icon size={24} aria-hidden /><h2 ref={heading} tabIndex={-1}>{article?.title ?? chapter.title}</h2></div>
            <p>{article?.summary ?? chapter.summary}</p>
            {action && <button type="button" className="documentation-action" onClick={() => onAction(action)}>
              {action === 'agents' ? 'Open Agents' : action === 'logs' ? 'Open Logs' : 'Open this section in Settings'}<ArrowUpRight size={15} aria-hidden />
            </button>}
          </header>
          {article ? <>
            {article.portKind && <NodePorts kind={article.portKind} />}
            {article.sections.map((section, i) => <DocumentationSection key={section.title} section={section} index={i} />)}
            {article.related?.length && <section className="documentation-section" aria-labelledby="doc-related">
              <h3 id="doc-related" tabIndex={-1}>Related topics</h3>
              <ul className="documentation-related">{article.related.map(id => {
                const related = articleMap.get(id)?.article;
                return related && <li key={id}><button type="button" onClick={() => open(id)}>{related.title}<ArrowRight size={14} aria-hidden /></button></li>;
              })}</ul>
            </section>}
          </> : <ul className="documentation-list" aria-label={'Topics in ' + chapter.title}>
            {chapter.articles.map(topic => <li key={topic.id}><button type="button" onClick={() => open(topic.id)}>
              <span><strong>{topic.title}</strong><span>{topic.summary}</span></span><ArrowRight size={17} aria-hidden />
            </button></li>)}
          </ul>}
        </article>
        {topics.length > 0 && <DocumentationOutline topics={topics} onSelect={id => open(page, id)} />}
      </div>}
    </div>
  </main>;
}
