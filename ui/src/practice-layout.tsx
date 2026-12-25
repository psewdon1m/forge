import { useId, useState, type ReactNode, type RefObject } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import './typing-trainer.css';

export function PracticeLayout({ name, settingsName, settings, input, children }: {
  name: string;
  settingsName: string;
  settings: ReactNode;
  input: RefObject<HTMLTextAreaElement | null>;
  children: ReactNode;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const sidebarId = useId();
  return <section className="typing-trainer" aria-label={name} data-settings-open={sidebarOpen}>
    <button type="button" className="typing-sidebar-toggle" aria-expanded={sidebarOpen} aria-controls={sidebarId}
      aria-label={sidebarOpen ? 'Hide practice settings' : 'Show practice settings'}
      data-help="Show or hide the practice settings. The current exercise stays in place."
      onPointerDown={event => {
        if (event.button === 0 && document.activeElement === input.current) event.preventDefault();
      }}
      onClick={() => setSidebarOpen(open => !open)}>
      {sidebarOpen ? <PanelLeftClose size={15} aria-hidden /> : <PanelLeftOpen size={15} aria-hidden />}
      {sidebarOpen ? 'Practice settings' : 'Show settings'}
    </button>
    <aside className="typing-sidebar" id={sidebarId} hidden={!sidebarOpen} aria-label={settingsName}>{settings}</aside>
    <div className="typing-stage">{children}</div>
  </section>;
}
