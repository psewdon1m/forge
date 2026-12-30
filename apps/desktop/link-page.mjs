import { classifyCommand, linkAction } from './link-evidence.mjs';
import { record, step } from './link-report.mjs';

// Executed in the isolated world. Never read input values or send page text back to Forge.
export function watchChanges() {
  if (globalThis.forgeWatch) return;
  const state = globalThis.forgeWatch = { changes: 0, lateCodes: 0, latePasswords: 0, changedForms: 0, clipped: false };
  const check = node => {
    if (!(node instanceof Element)) return;
    if (node.matches('input[autocomplete="one-time-code"]') || node.querySelector('input[autocomplete="one-time-code"]')) state.lateCodes++;
    if (node.matches('input[type="password"]') || node.querySelector('input[type="password"]')) state.latePasswords++;
  };
  const observer = new MutationObserver(records => {
    for (const item of records) {
      if (++state.changes > 2000) {
        state.clipped = true;
        observer.disconnect();
        break;
      }
      if (item.attributeName === 'action' || item.attributeName === 'formaction') state.changedForms++;
      if (item.type === 'attributes') check(item.target);
      for (const node of item.addedNodes) check(node);
    }
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true,
    attributeFilter: ['action', 'formaction', 'type', 'autocomplete'] });
}

export function pageEvidence() {
  const hosts = new Set();
  const links = [];
  const seen = new Set();
  const queue = [document];
  let forms = 0, fields = 0, scripts = 0, frames = 0, readFrames = 0, passwords = 0, codes = 0;
  let images = 0, downloads = 0, foreignPassword = false, insecureForm = false, refresh = false;
  let command = false, scare = false, documentation = false, lure = false, overlay = false, clipped = false;
  let textBudget = 32000;
  for (let index = 0; index < queue.length && index < 32; index++) {
    const root = queue[index];
    const doc = root.ownerDocument ?? root;
    const elements = root.querySelectorAll('*');
    if (elements.length > 10000) clipped = true;
    for (const element of Array.from(elements).slice(0, 10000)) {
      if (element.shadowRoot) queue.push(element.shadowRoot);
      if (element.tagName === 'IFRAME') {
        frames++;
        try {
          if (element.contentDocument) { queue.push(element.contentDocument); readFrames++; }
        } catch { /* Cross-origin frames stay inaccessible. */ }
      }
      if (element.matches('input,textarea,select')) {
        if (++fields > 500) { clipped = true; continue; }
        if (element.type === 'password') passwords++;
        if (element.autocomplete === 'one-time-code') codes++;
      }
      if (element.tagName === 'SCRIPT') scripts++;
      if (element.tagName === 'IMG') images++;
      if (element.matches('meta[http-equiv="refresh" i]')) refresh = true;
      if (element.matches('form')) {
        if (++forms > 100) { clipped = true; continue; }
        const controls = Array.from(element.elements).slice(0, 500);
        const hasPassword = controls.some(field => field.type === 'password');
        const recipients = [element.action, ...controls.filter(c => c.hasAttribute('formaction')).map(c => c.formAction)];
        for (const target of recipients) {
          try {
            const url = new URL(target || doc.URL, doc.baseURI);
            if (hosts.size < 100) hosts.add(url.hostname);
            else clipped = true;
            if (hasPassword && url.origin !== new URL(doc.URL).origin) foreignPassword = true;
            if (url.protocol === 'http:') insecureForm = true;
          } catch { clipped = true; }
        }
      }
      if (element.matches('a[href],area[href]') && element.getClientRects().length) {
        if (links.length >= 1000 || element.href.length > 4096) { clipped = true; continue; }
        const download = element.hasAttribute('download');
        if (download) downloads++;
        const href = element.href;
        if (!seen.has(href)) seen.add(href);
        links.push({ href, download, readme: !!element.closest('article.markdown-body, #readme') });
      }
      if (element.matches('dialog[open], [role="dialog"], [aria-modal="true"]') && element.getClientRects().length) overlay = true;
    }
    const body = root.body ?? root;
    const text = body.innerText ?? body.textContent ?? '';
    if (text.length > textBudget) clipped = true;
    const sample = text.slice(0, textBudget);
    textBudget -= sample.length;
    const instruction = /(?:paste|run|execute|вставьте|выполните|запустите).{0,70}(?:powershell|terminal|command|команд|win\s*\+\s*r)/i;
    const sampleCode = [...root.querySelectorAll('pre,code')].slice(0, 100).map(node => node.textContent.slice(0, 512));
    if (sampleCode.some(code => instruction.test(code))) documentation = true;
    if (instruction.test(sample) && !sampleCode.some(code => instruction.test(code) && sample.includes(code))) command = true;
    if (/verify|captcha|verification|подтвердите|проверка/i.test(sample)) lure = true;
    if (/your (?:pc|device|computer) is infected|ваш компьютер зараж[её]н|critical security alert/i.test(sample)) scare = true;
  }
  const brand = ['paypal', 'microsoft', 'google', 'apple', 'amazon', 'telegram', 'github'].find(name => document.title.toLowerCase().includes(name));
  return { forms, fields, scripts, frames, readFrames, passwords, codes, downloads, images, links,
    actionHosts: [...hosts], unique: seen.size, foreignPassword, insecureForm, refresh, command, scare, documentation,
    lure, overlay, changes: globalThis.forgeWatch, clipped: clipped || queue.length > 32 || frames > readFrames || !!globalThis.forgeWatch?.clipped,
    impersonation: !!brand && !location.hostname.split('.').includes(brand) && passwords > 0 };
}

export function mergePage(report, sample, ms) {
  const previous = report.page;
  const actions = new Map((previous?.actions ?? []).map(action => [action.href, action]));
  const hosts = new Set(previous?.actionHosts);
  for (const host of sample.actionHosts) hosts.add(host);
  let omitted = 0;
  const occurrences = new Map();
  for (const link of sample.links) {
    if (!/^https?:\/\//i.test(link.href)) continue;
    const count = (occurrences.get(link.href) ?? 0) + 1;
    occurrences.set(link.href, count);
    const action = linkAction(link.href);
    if (link.download && action.role === 'navigation') action.role = 'file';
    if (link.readme && action.role === 'navigation') action.role = 'readme';
    if (actions.size >= 256 && !actions.has(link.href)) { omitted++; continue; }
    const prior = actions.get(link.href);
    actions.set(link.href, { ...link, ...action, count: Math.max(count, prior?.count ?? 0),
      target: action.candidate ? new URL(action.candidate).hostname : '', first: prior?.first ?? ms });
  }
  const page = report.page = { ...sample, links: sample.links.length, actionHosts: [...hosts].slice(0, 100),
    actions: [...actions.values()], hosts: new Set([...actions.values()].map(a => a.host)).size,
    snapshots: [...(previous?.snapshots ?? []), { ms, forms: sample.forms, passwords: sample.passwords, codes: sample.codes,
      links: sample.links.length, frames: sample.frames, readFrames: sample.readFrames }] };
  for (const key of ['foreignPassword', 'insecureForm', 'impersonation', 'command', 'scare', 'refresh', 'documentation']) {
    page[key] ||= !!previous?.[key];
  }
  if (previous && (sample.codes > previous.codes || sample.passwords > previous.passwords || hosts.size > previous.actionHosts.length ||
      sample.changes?.lateCodes || sample.changes?.latePasswords || sample.changes?.changedForms)) {
    record(report, 'Phishing', 'New fields or form recipients appeared after the first observation.', 'medium', 'yellow', 'late_change');
  }
  if (page.foreignPassword || page.insecureForm) {
    record(report, 'Phishing', 'A password form targets a different host or a form uses HTTP.', 'high', 'red', 'form_target');
  } else if (page.passwords || page.codes) {
    record(report, 'Phishing', 'The page requests a password or verification code. Verify the host.', 'low');
  }
  if (page.impersonation) record(report, 'Impersonation', 'A brand in the page title differs from the sign-in domain.');
  const context = classifyCommand({ codeBlock: page.documentation, verificationLure: sample.lure,
    pasteAndRunInstruction: page.command, interceptingOverlay: sample.overlay });
  if (page.command) record(report, 'Deception', 'The page asks the visitor to run a command.',
    context.clickFixHigh ? 'high' : 'medium', context.clickFixHigh ? 'red' : 'yellow', 'command');
  if (page.scare) record(report, 'Deception', 'The page displays an infection warning.');
  if (page.refresh) record(report, 'Redirect', 'The page contains an automatic refresh directive.');
  if (page.actions.some(item => item.role === 'file')) {
    record(report, 'Downloads', 'A file link was found. Its content was not inspected.', 'low', 'yellow', 'file_candidate');
  }
  if ((sample.clipped || omitted || hosts.size > 100) && !report.flags.includes('dom_limit')) report.flags.push('dom_limit');
  step(report, 'page', report.flags.includes('dom_limit') ? 'partial' : 'complete', page.snapshots.length, omitted,
    report.flags.includes('dom_limit') ? 'dom_limit' : '');
}
