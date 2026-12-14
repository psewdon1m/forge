import { useEffect, useState } from 'react';
import { DocumentaryFile } from './documentary-plain';
import type { SourceFile } from './project-api';

type Props = { projectId: string; nodeId: string; revision: number; active?: boolean };

function useContents({ projectId, nodeId, revision, active = true }: Props) {
  const [contents, setContents] = useState<{ files: SourceFile[]; text?: string | null }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const api = window.forge?.project;
    if (!active || !api) return;
    let current = true;
    let request = 0;
    const refresh = () => {
      const token = ++request;
      void api.poolContents({ projectId, nodeId }).then(reply => {
        if (!current || token !== request) return;
        if (reply.ok) { setContents(reply.value); setError(''); }
        else setError(reply.error.message);
      }).catch(() => { if (current && token === request) setError('Pool contents are unavailable.'); });
    };
    const unsubscribe = api.onDirectoryChanged(id => { if (id === projectId) refresh(); });
    refresh();
    return () => { current = false; unsubscribe(); };
  }, [projectId, nodeId, revision, active]);
  return { contents, error };
}

export function PoolPreview(props: Props) {
  const { contents } = useContents(props);
  const count = contents?.files.length ?? 0;
  return <div className="card-preview">{count} {count === 1 ? 'file' : 'files'}</div>;
}

export function PoolPlain(props: Props) {
  const { contents, error } = useContents(props);
  return <section className="documentary-plain" aria-label="Pool contents">
    {error ? <p role="alert">{error}</p> : !contents ? <p role="status">Reading Pool…</p> : <>
      <header className="documentary-revision">{contents.files.length} files</header>
      {contents.text && <details className="pool-linked-text">
        <summary>Linked text</summary>
        <pre>{contents.text}</pre>
      </details>}
      {contents.files.map(file => <DocumentaryFile key={file.versionId} file={file} projectId={props.projectId} targetId={props.nodeId} />)}
    </>}
  </section>;
}
