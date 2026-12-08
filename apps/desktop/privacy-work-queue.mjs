const maxWorkers = 2;
const maxWaiting = 16;

export class PrivacyWorkQueue {
  #running = new Set();
  #waiting = [];

  acquire(projectId, { signal, background = false } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const canStart = this.#running.size < maxWorkers && !this.#running.has(projectId);
    if (!canStart && this.#waiting.length >= maxWaiting) {
      return Promise.reject(Object.assign(new Error('The privacy analysis queue is full. Try again when a task finishes.'), {
        code: 'PRIVACY_QUEUE_FULL',
      }));
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.#waiting.indexOf(request);
        if (index === -1) return;
        this.#waiting.splice(index, 1);
        reject(signal.reason);
        this.#advance();
      };
      const request = { projectId, background, signal, abort, resolve };
      this.#waiting.push(request);
      signal?.addEventListener('abort', abort, { once: true });
      this.#advance();
    });
  }

  #advance() {
    while (this.#running.size < maxWorkers) {
      const available = job => !this.#running.has(job.projectId);
      let index = this.#waiting.findIndex(job => !job.background && available(job));
      if (index === -1) index = this.#waiting.findIndex(available);
      if (index === -1) return;
      const [job] = this.#waiting.splice(index, 1);
      job.signal?.removeEventListener('abort', job.abort);
      this.#running.add(job.projectId);
      let released = false;
      job.resolve(() => {
        if (released) return;
        released = true;
        this.#running.delete(job.projectId);
        this.#advance();
      });
    }
  }
}
