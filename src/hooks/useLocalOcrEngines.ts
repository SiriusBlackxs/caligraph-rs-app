import { useCallback, useEffect, useRef, useState } from 'react';
import { readPreference, writePreference } from '../engine/preferences';
import type { RecognitionEngineId, RecognitionTriggerMode } from '../engine/recognitionEngines';
import {
  deactivateLocalEngine,
  getLocalEngineStates,
  loadLocalEngine,
  restartLocalEngine,
  subscribeLocalEngineStates,
  switchLocalEngineDevice,
  unloadLocalEngine,
  type LocalEngineStates,
} from '../engine/localOcrClient';
import type { RecognitionLang } from '../engine/types';

interface UseLocalOcrEnginesOptions {
  onAbortActiveEngine: () => void;
}

export function useLocalOcrEngines({ onAbortActiveEngine }: UseLocalOcrEnginesOptions) {
  const [recognitionLang, setRecognitionLang] = useState<RecognitionLang>(() =>
    readPreference('recognitionLang'),
  );
  const [recognitionEngine, setRecognitionEngine] = useState<RecognitionEngineId>(() =>
    readPreference('recognitionEngine'),
  );
  const [recognitionTriggerMode, setRecognitionTriggerMode] = useState<RecognitionTriggerMode>(() =>
    readPreference('recognitionTriggerMode'),
  );
  const [localEngineStates, setLocalEngineStates] = useState<LocalEngineStates>(() =>
    getLocalEngineStates(),
  );

  useEffect(() => subscribeLocalEngineStates(setLocalEngineStates), []);

  const recognitionLangRef = useRef<RecognitionLang>(recognitionLang);
  recognitionLangRef.current = recognitionLang;
  const recognitionEngineRef = useRef<RecognitionEngineId>(recognitionEngine);
  recognitionEngineRef.current = recognitionEngine;
  const recognitionTriggerModeRef = useRef<RecognitionTriggerMode>(recognitionTriggerMode);
  recognitionTriggerModeRef.current = recognitionTriggerMode;
  const localEngineStatesRef = useRef<LocalEngineStates>(localEngineStates);
  localEngineStatesRef.current = localEngineStates;

  const onAbortRef = useRef(onAbortActiveEngine);
  onAbortRef.current = onAbortActiveEngine;

  const handleRecognitionLangChange = useCallback((lang: RecognitionLang) => {
    setRecognitionLang(lang);
    writePreference('recognitionLang', lang);
  }, []);

  const handleRecognitionEngineChange = useCallback((engine: RecognitionEngineId) => {
    setRecognitionEngine(engine);
    writePreference('recognitionEngine', engine);
  }, []);

  const handleRecognitionTriggerModeChange = useCallback((mode: RecognitionTriggerMode) => {
    setRecognitionTriggerMode(mode);
    writePreference('recognitionTriggerMode', mode);
  }, []);

  const handleLoadLocalEngine = useCallback((engine: Exclude<RecognitionEngineId, 'auto'>) => {
    void loadLocalEngine(engine).catch(() => {
      // Error state is already published through localEngineStates
    });
  }, []);

  const handleDeactivateLocalEngine = useCallback(
    (engine: Exclude<RecognitionEngineId, 'auto'>) => {
      if (
        engine === recognitionEngineRef.current ||
        localEngineStatesRef.current[engine]?.status === 'running' ||
        localEngineStatesRef.current[engine]?.status === 'loading'
      ) {
        onAbortRef.current();
      }
      void deactivateLocalEngine(engine);
    },
    [],
  );

  const handleUnloadLocalEngine = useCallback((engine: Exclude<RecognitionEngineId, 'auto'>) => {
    if (
      engine === recognitionEngineRef.current ||
      localEngineStatesRef.current[engine]?.status === 'running' ||
      localEngineStatesRef.current[engine]?.status === 'loading'
    ) {
      onAbortRef.current();
    }
    void unloadLocalEngine(engine);
  }, []);

  const handleRestartLocalEngine = useCallback((engine: Exclude<RecognitionEngineId, 'auto'>) => {
    if (
      engine === recognitionEngineRef.current ||
      localEngineStatesRef.current[engine]?.status === 'running' ||
      localEngineStatesRef.current[engine]?.status === 'loading'
    ) {
      onAbortRef.current();
    }
    void restartLocalEngine(engine);
  }, []);

  const handleSwitchEngineDevice = useCallback(
    (engine: Exclude<RecognitionEngineId, 'auto'>, device: 'webgpu' | 'wasm') => {
      if (
        recognitionEngineRef.current === engine ||
        localEngineStatesRef.current[engine]?.status === 'running' ||
        localEngineStatesRef.current[engine]?.status === 'loading'
      ) {
        onAbortRef.current();
      }
      void switchLocalEngineDevice(engine, device).catch(() => {
        // Error state is already published through localEngineStates
      });
    },
    [],
  );

  return {
    recognitionLang,
    recognitionLangRef,
    recognitionEngine,
    recognitionEngineRef,
    recognitionTriggerMode,
    recognitionTriggerModeRef,
    localEngineStates,
    localEngineStatesRef,
    handleRecognitionLangChange,
    handleRecognitionEngineChange,
    handleRecognitionTriggerModeChange,
    handleLoadLocalEngine,
    handleDeactivateLocalEngine,
    handleUnloadLocalEngine,
    handleRestartLocalEngine,
    handleSwitchEngineDevice,
  };
}
