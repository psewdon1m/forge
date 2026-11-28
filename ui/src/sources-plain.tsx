import { ArrowUpRight, Globe } from 'lucide-react';

export type WebSource = { nodeId: string; title: string; url: string };

export function SourcesPlain({ items, onOpen }: { items: WebSource[]; onOpen: (nodeId: string) => void }) {
  return items.length ? <ul className="source-cards" aria-label="Sources">{items.map(item => <li key={item.url}>
    <button type="button" onClick={() => onOpen(item.nodeId)}>
      <Globe size={16} /><strong>{item.title}</strong><ArrowUpRight size={15} />
      <span>{item.url}</span>
    </button>
  </li>)}</ul> : <p role="status">Connect Site or Sources to collect links here.</p>;
}
