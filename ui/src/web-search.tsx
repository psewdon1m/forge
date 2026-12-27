import { useId, useLayoutEffect, useRef, useState } from 'react';
import { BookOpenText, Globe, Search, SquarePlay } from 'lucide-react';

const shortcuts = [
  { title: 'Wikipedia', detail: 'wikipedia.org', url: 'https://www.wikipedia.org/', Icon: BookOpenText },
  { title: 'YouTube', detail: 'youtube.com', url: 'https://www.youtube.com/', Icon: SquarePlay },
];

function searchChoice(query: string, publicAddress: (value: string) => string | undefined) {
  const address = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(query)
    ? 'https://' + query : query;
  const url = publicAddress(address);
  if (url) return { title: 'Open website', detail: new URL(url).hostname, url: address, Icon: Globe };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return { title: 'Check address', detail: 'Link Inspection', url: query, Icon: Globe };
  const google = new URL('https://www.google.com/search');
  google.searchParams.set('q', query);
  return google.href.length <= 4096
    ? { title: 'Search Google', detail: query, url: google.href, Icon: Search }
    : undefined;
}

export function WebSearch({ publicAddress, onChoose, onClose }: {
  publicAddress: (value: string) => string | undefined;
  onChoose: (url: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const text = query.trim();
  const key = text.toLowerCase();
  const sites = shortcuts.filter(site => site.title.toLowerCase().includes(key) || site.detail.includes(key));
  const primary = text ? searchChoice(text, publicAddress) : undefined;
  const choices = primary ? [primary, ...sites] : sites;
  const selected = choices[index];

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  function dismiss() {
    dialog.current?.close();
    onClose();
  }

  function choose(url: string) {
    dialog.current?.close();
    onChoose(url);
  }

  return <dialog ref={dialog} className="web-search" aria-label="Web search"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => {
      if (event.target === event.currentTarget) dismiss();
    }}>
    <form onSubmit={event => {
      event.preventDefault();
      if (selected) choose(selected.url);
    }}>
      <div className="web-search-field">
        <Search size={16} aria-hidden />
        <input autoFocus aria-label="Search query" role="combobox" aria-autocomplete="list"
          aria-expanded={choices.length > 0} aria-controls={list}
          aria-activedescendant={selected ? list + '-' + index : undefined}
          placeholder="Search…" value={query} maxLength={400} spellCheck={false} autoComplete="off"
          onChange={event => { setQuery(event.currentTarget.value); setIndex(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !choices.length) return;
            const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!direction) return;
            event.preventDefault();
            setIndex(current => (current + direction + choices.length) % choices.length);
          }} />
      </div>
      <div id={list} className="web-search-results" role="listbox" aria-label="Search suggestions" hidden={!choices.length}>
        {choices.map(({ title, detail, url, Icon }, i) =>
          <button key={url} id={list + '-' + i} type="button" role="option" tabIndex={-1} aria-selected={i === index}
            onMouseMove={() => setIndex(i)} onClick={() => choose(url)}>
            <Icon size={16} aria-hidden />
            <span className="web-search-title">{title}</span>
            <span className="web-search-detail" title={detail}>{detail}</span>
          </button>)}
      </div>
    </form>
  </dialog>;
}
