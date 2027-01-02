import React from 'react';

const PIPELINE_STAGES = [
  {
    index: '01',
    title: 'Acquisizione Tavoletta & Fallback Velocità',
    detail:
      'Cattura posizione e pressione nativa dal protocollo Linux Wayland/X11. Quando il compositor omette la pressione del pennino, VelocityPressureEstimator sintetizza una curva inversamente proporzionale alla velocità istantanea (tratti lenti più spessi, tratti rapidi più sottili).',
    module: 'src/prediction.rs',
  },
  {
    index: '02',
    title: 'One Euro Filter & Predizione Cinematica 144Hz+',
    detail:
      'Ogni campione attraversa un filtro adattivo One Euro (default Rust: min_cutoff = 1.3 Hz, beta = 0.035; taratura attiva web: minCutoff = 3.4 Hz, beta = 0.045) per sopprimere il micro-tremolio della mano senza ritardo. predict_next_frame stima 1 frame di anticipo tramite velocità e accelerazione smorzata.',
    module: 'src/filters.rs · src/prediction.rs',
  },
  {
    index: '03',
    title: 'Mesh Triangolate Ribbon su GPU (wgpu)',
    detail:
      'build_ribbon_mesh estrude i campioni lungo le normali tangenti generando vertex/index buffer a spessore variabile con terminazioni arrotondate, renderizzati in un unico pass GPU senza allocazioni GC.',
    module: 'src/mesh.rs · src/app.rs',
  },
  {
    index: '04',
    title: 'Clustering Asincrono, Rete Locale Int8 & Motore Calligrafico',
    detail:
      'Un worker thread dedicato su crossbeam-channel raggruppa i tratti vicini nello spazio/tempo e li classifica tramite MLP locale Int8 fuso con DTW e decodifica lessicale Viterbi IT/EN. beautify_cluster applica deskew locale, normalizzazione outlier, modalità Debole/Forte e ricostruzione CubicBez con modulazione del pennino a 35°.',
    module: 'src/clustering.rs · src/local_nn.rs · src/lexicon.rs · src/calligraphy.rs',
  },
  {
    index: '05',
    title: 'Undo/Redo a Due Stadi, Bridge AI & Esportazione .xopp',
    detail:
      'Annullare un tratto calligrafico ripristina prima il tratto grezzo originale, poi lo rimuove al secondo comando. Ogni cluster stabilizzato può essere inoltrato su Unix socket ($XDG_RUNTIME_DIR/caligraph-ai.sock o /tmp/caligraph-ai-<uid>.sock) e l’intero foglio viene esportato in XML compresso GZIP compatibile con Xournal++.',
    module: 'src/history.rs · src/ai_bridge.rs · src/xopp.rs',
  },
];

export const ArchitectureView: React.FC = () => {
  return (
    <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="pb-6 border-b border-neutral-800">
        <h1 className="text-xl sm:text-2xl font-semibold text-neutral-100">
          Architettura del Sistema caligraph-rs
        </h1>
        <p className="mt-1.5 text-sm text-neutral-400 max-w-2xl">
          Pipeline zero-GC progettata per mantenere il loop grafico a 144Hz+ isolato
          dall&apos;elaborazione geometrica asincrona e dai futuri riconoscitori AI.
        </p>
      </div>

      <div className="mt-6 divide-y divide-neutral-800 border border-neutral-800 rounded-xl bg-neutral-900/40">
        {PIPELINE_STAGES.map((stage) => (
          <div key={stage.index} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
            <span className="font-mono text-sm font-semibold text-amber-400 tabular-nums shrink-0 pt-0.5">
              {stage.index}.
            </span>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 className="text-base font-semibold text-neutral-100">{stage.title}</h2>
                <span className="text-xs font-mono text-neutral-400 break-words">{stage.module}</span>
              </div>
              <p className="mt-1.5 text-sm text-neutral-300 leading-relaxed">{stage.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
