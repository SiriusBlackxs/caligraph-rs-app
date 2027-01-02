import { strToU8, zipSync } from 'fflate';
import cargoToml from '../../rust-crate/caligraph-rs/Cargo.toml?raw';
import readmeMd from '../../rust-crate/caligraph-rs/README.md?raw';
import mainRs from '../../rust-crate/caligraph-rs/src/main.rs?raw';
import appRs from '../../rust-crate/caligraph-rs/src/app.rs?raw';
import filtersRs from '../../rust-crate/caligraph-rs/src/filters.rs?raw';
import predictionRs from '../../rust-crate/caligraph-rs/src/prediction.rs?raw';
import meshRs from '../../rust-crate/caligraph-rs/src/mesh.rs?raw';
import clusteringRs from '../../rust-crate/caligraph-rs/src/clustering.rs?raw';
import calligraphyRs from '../../rust-crate/caligraph-rs/src/calligraphy.rs?raw';
import glyphsRs from '../../rust-crate/caligraph-rs/src/glyphs.rs?raw';
import localNnRs from '../../rust-crate/caligraph-rs/src/local_nn.rs?raw';
import lexiconRs from '../../rust-crate/caligraph-rs/src/lexicon.rs?raw';
import historyRs from '../../rust-crate/caligraph-rs/src/history.rs?raw';
import aiBridgeRs from '../../rust-crate/caligraph-rs/src/ai_bridge.rs?raw';
import shapesRs from '../../rust-crate/caligraph-rs/src/shapes.rs?raw';
import xoppRs from '../../rust-crate/caligraph-rs/src/xopp.rs?raw';
import realSamplesTxt from '../../rust-crate/caligraph-rs/src/real_handwriting_samples.txt?raw';
import otherSamplesTxt from '../../rust-crate/caligraph-rs/src/other_writer_samples.txt?raw';
import otherUpperSamplesTxt from '../../rust-crate/caligraph-rs/src/other_writer_uppercase_samples.txt?raw';
import aiDaemonPy from '../../rust-crate/caligraph-rs/ai-daemon/gemini_socket_bridge.py?raw';

interface RustSourceFile {
  path: string;
  role: string;
  content: string;
}

export const RUST_SOURCE_FILES: RustSourceFile[] = [
  { path: 'Cargo.toml', role: 'Manifest crate (eframe, wgpu, kurbo, flate2, crossbeam)', content: cargoToml },
  { path: 'src/main.rs', role: 'Entry point Linux Wayland/X11 con backend wgpu', content: mainRs },
  { path: 'src/app.rs', role: 'Loop grafico eframe, input tavoletta, selezione, pan/zoom, figure e import/export .xopp', content: appRs },
  { path: 'src/filters.rs', role: 'One Euro Filter (1€) anti-tremolio su X, Y e pressione', content: filtersRs },
  { path: 'src/prediction.rs', role: 'Predizione cinematica 1-frame e fallback pressione su velocità', content: predictionRs },
  { path: 'src/mesh.rs', role: 'Generatore mesh triangolate ribbon a spessore variabile per GPU', content: meshRs },
  { path: 'src/shapes.rs', role: 'Generatori figure geometriche (Linea, Freccia, Rettangolo, Cerchio) e hit-test gomma/selezione', content: shapesRs },
  { path: 'src/clustering.rs', role: 'Worker thread asincrono per clustering spazio-temporale e riconoscimento locale', content: clusteringRs },
  { path: 'src/local_nn.rs', role: 'Rete neurale MLP locale quantizzata Int8 (190→160→73 classi, zero dipendenze ONNX)', content: localNnRs },
  { path: 'src/lexicon.rs', role: 'Decodificatore lessicale Viterbi IT/EN con bigrammi per disambiguazione parole', content: lexiconRs },
  { path: 'src/glyphs.rs', role: 'Libreria glifi Chancery Italic (inclusi accenti italiani e punteggiatura) + classificatore ibrido NN+DTW', content: glyphsRs },
  { path: 'src/calligraphy.rs', role: 'Deskew locale, kerning ottico, modalità Debole/Forte e sintesi glifi standard', content: calligraphyRs },
  { path: 'src/history.rs', role: 'Stack Undo/Redo (calligrafia -> grezzo, gomma, spostamento selezione)', content: historyRs },
  { path: 'src/ai_bridge.rs', role: 'Bridge Unix Domain Socket JSON non bloccante per motori AI esterni', content: aiBridgeRs },
  { path: 'src/xopp.rs', role: 'Importazione ed esportazione nativa .xopp (XML compresso GZIP compatibile Xournal++)', content: xoppRs },
  { path: 'ai-daemon/gemini_socket_bridge.py', role: 'Demone companion Linux su $XDG_RUNTIME_DIR/caligraph-ai.sock o /tmp/caligraph-ai-<uid>.sock per analisi contestuale Gemini', content: aiDaemonPy },
  { path: 'README.md', role: 'Guida compilazione Linux e specifiche architetturali', content: readmeMd },
];

export function buildRustCrateZip(): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of RUST_SOURCE_FILES) {
    entries[`caligraph-rs/${file.path}`] = strToU8(file.content);
  }
  entries['caligraph-rs/src/real_handwriting_samples.txt'] = strToU8(realSamplesTxt);
  entries['caligraph-rs/src/other_writer_samples.txt'] = strToU8(otherSamplesTxt);
  entries['caligraph-rs/src/other_writer_uppercase_samples.txt'] = strToU8(otherUpperSamplesTxt);
  return zipSync(entries);
}
