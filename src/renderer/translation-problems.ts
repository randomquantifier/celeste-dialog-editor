import {useEffect, useRef, useState} from 'react';
import {DialogueDocument} from '../core/document.ts';
import {missingTranslation} from '../core/structural-diagnostics.ts';
import type {TranslationFinding, TranslationSettings} from '../core/diagnostics.ts';
import type {ProjectInfo} from '../shared.ts';
import type {ScanRequest} from './diagnostics.ts';
import type {LanguageSession} from './session.ts';

export function useTranslationProblems(project: ProjectInfo | undefined, sessions: ReadonlyMap<string, LanguageSession>,
  settings: TranslationSettings, request: ScanRequest | undefined, id: string) {
  const entryId = request ? undefined : id;
  const disk = useRef(new Map<string, Promise<DialogueDocument>>());
  const readContext = useRef<{project?: ProjectInfo; request?: ScanRequest}>(undefined);
  const [result, setResult] = useState<{request?: ScanRequest; entryId?: string; settings: TranslationSettings;
    findings: TranslationFinding[]; failed: string[]; phase: 'scanning' | 'complete' | 'cancelled'}>();
  useEffect(() => {
    if (readContext.current?.project !== project || (request?.refresh && request !== readContext.current?.request)) disk.current.clear();
    readContext.current = {project, request};
    if (!project || !settings.enabled || !project.languages.includes(settings.reference) || entryId === '') return;
    const targetFiles = settings.targets.filter(file => file !== settings.reference && project.languages.includes(file) &&
      (request?.scope !== 'language' || request.files.includes(settings.reference) || request.files.includes(file)));
    if (!targetFiles.length) return;
    const files = [settings.reference, ...targetFiles];
    const projectId = project.id;
    const signal = request?.controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    let disposed = false;
    const publish = (phase: 'scanning' | 'complete' | 'cancelled', findings: TranslationFinding[] = [], failed: string[] = []) => {
      setResult({request, entryId, settings, findings, failed, phase});
    };

    function read(file: string) {
      const session = sessions.get(file);
      if (session) return Promise.resolve(session.snapshot());
      let value = disk.current.get(file);
      if (!value) {
        value = window.editor.readLanguage(projectId, file).then(({sourceId, bytes}) => DialogueDocument.fromBytes(sourceId, bytes));
        disk.current.set(file, value);
      }
      return value;
    }

    async function compare(version: number) {
      const current = () => !disposed && version === generation && !signal?.aborted;
      const loaded = new Map<string, DialogueDocument>();
      const failed: string[] = [];
      for (const file of files) {
        try {loaded.set(file, await read(file));}
        catch {
          if (!current()) return;
          disk.current.delete(file);
          failed.push(file);
        }
        if (!current()) return;
      }
      const reference = loaded.get(settings.reference);
      const findings: TranslationFinding[] = [];
      if (reference) {
        const selected = entryId === undefined ? undefined : reference.getEntry(entryId);
        const entries = entryId === undefined ? reference.entries : selected ? [selected] : [];
        let deadline = performance.now() + 6;
        for (const entry of entries) {
          if (reference.getEntry(entry.id) === entry) for (const file of targetFiles) {
            const target = loaded.get(file);
            const finding = target && missingTranslation(settings.reference, entry, file, target);
            if (finding) findings.push(finding);
          }
          if (performance.now() >= deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (!current()) return;
            deadline = performance.now() + 6;
          }
        }
      }
      if (current()) publish('complete', findings, failed);
    }

    function schedule(delay: number) {
      if (signal?.aborted) return;
      const version = ++generation;
      clearTimeout(timer);
      publish('scanning');
      timer = setTimeout(() => void compare(version), delay);
    }

    const unsubscribes = files.flatMap(file => {
      const session = sessions.get(file);
      if (!session) return [];
      let catalog = session.snapshot().catalogKey;
      return [session.subscribe(() => {
        const next = session.snapshot().catalogKey;
        if (next === catalog) return;
        catalog = next;
        schedule(110);
      })];
    });
    const cancel = () => {clearTimeout(timer); publish('cancelled');};
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    else schedule(0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [project, sessions, settings, request, entryId]);
  return settings.enabled && result?.settings === settings && result.request === request && result.entryId === entryId ? result : undefined;
}
