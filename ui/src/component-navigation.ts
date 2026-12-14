import type { PipelineComponentId } from './project-api';

export function openComponent(id: PipelineComponentId) {
  window.dispatchEvent(new CustomEvent('forge:open-component', { detail: id }));
}
