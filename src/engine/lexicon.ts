import type { OfflineGlyphGuess } from './glyphs';

const RAW_WORDS =
  'a ad ai al alla alle allo agli all anche ancora andare anno anni acqua adesso altro altra altri altre ' +
  'amore appunti aria arte attenzione attesa attuale aura avere azione azioni ' +
  'abbastanza abbiamo avete hanno abbia abbiano abito abitare abitudine accademia accanto accettare accendere ' +
  'accidente acciaio accordo acque adatto addio affare affatto affermare affrontare agenda agenzia ' +
  'aggiungere agile agire aglio agosto aiuto aiutare albero alberi alcuna alcuno alcuni alcune allegria ' +
  'allievo allievi allora alto alta alti alte altezza alzare amare amaro ambiente amico amica amici amiche ' +
  'ammettere ampio analisi analizzare analogia andiamo andato andata andati andate ' +
  'angelo angolo anima animale animali animo annoiare antico antica antichi antiche anzi aperto aperta ' +
  'appena appare apparire appartamento appartenere appello appendere appeso applaudire applicare ' +
  'appoggiare appuntamento apposta apprendere apprezzare aprire aprile arco argento argomento ' +
  'arma armadio arrivare arrivo arrosto articolo artisti artista ascensore ascoltare aspettare aspetto ' +
  'assai assenza assente assoluto assolvere assumere assunto astronomia atmosfera attacco attento ' +
  'atterrare attivare attività attivo atto attore attrice attrarre attraversare attualmente auguri ' +
  'aumentare aumento autobus autore autorità autunno avanzare avanti avrei avresti avrebbe ' +
  'avremmo avreste avrebbero avuto avuta avuti avute avvertire avvicinare avviso avvocato azienda ' +
  'bacio bagaglio bagno ballare ballo bambino bambina bambini bambine banca banco banda bandiera bar ' +
  'barba barca base basi basso bassa bassi basse bastare battaglia battuta bello bella belli belle ' +
  'benché bene beni benissimo benzina bere bestia bianco bianca bianchi bianche bibita biblioteca ' +
  'bicchiere bicicletta biglietto bilancio binario biologico biologia biondo bisogno bisogni ' +
  'blocco blu bocca bolletta borsa bosco bottiglia bottone braccio braccia bravo brava bravi brave ' +
  'breve brillare brivido bruciare bruno brutto brutta brutti brutte buca buco buio buono buona buoni buone buon ' +
  'buongiorno buonasera buonanotte burro busta buttare ' +
  'cabina caccia cacciare cadere caffè dà sè calcio calcolare calcolo caldo calda caldi calde ' +
  'calma calmo calore calza calze cambiare cambio camera camere camicia camminare cammino ' +
  'campagna campana campione campo campi canale cancello cancellare candela cane cani cantare canto ' +
  'capace capacità capelli capello capire capitale capitare capitolo capo cappello cappotto ' +
  'capra carattere caratteri caratteristica carbone carcere carico carica caro cara cari care ' +
  'carne carota carrozza carta carte cartella cartolina casa case cascata casella casi caso cassa ' +
  'castello catalogo categoria catena cattivo cattura causa causare cavallo cavalli cavo ' +
  'celebrazione celebre cella cellulare cena cenare centinaio cento centrale centro cercare cerchio ' +
  'cerimonia certo certa certi certe certamente cervello cespuglio che chi chiamare chiaro chiara ' +
  'chiari chiare chiaramente chiave chiavi chiedere chiesa chiese chilometro chimica chiodo ' +
  'chitarra chiudere chiuso chiusura ci ciao ciascuno cibo ciclo cieco cielo cifra cima ' +
  'cinema cinque cinquanta circa circolare circolo circostanza citare città cittadino civile ' +
  'classe classi classico clima clinica club codice coda cognome coincidenza colazione col ' +
  'colle collega collegamento collegare colleghi collera collina collo collocare colloquio ' +
  'colore colori colpa colpire colpo coltello comandare comando combattere combinare come ' +
  'cominciare commento commercio commedia comodo compagnia compagno comparire compartimento ' +
  'compensare competere compiere compito compiti compleanno completo completare complesso ' +
  'complicato comporre comportamento comportare comprare comprendere compressione comune comuni ' +
  'comunicare comunicazione con concepire concentrare concetto concernere concludere conclusione ' +
  'concordare concorso condizione condurre conferenza confermare confessare confidenza confine ' +
  'confronto confondere confusione congedo congresso conoscere conoscenza conseguenza consentire ' +
  'conservare considerare consiglio consistere consolidare consumare contatto contadino contare ' +
  'conte contenere contenuto contento contestuale contesto continuare continuo conto contro ' +
  'controllo controllare convenire convento conversazione convincere convinto coppia coperta ' +
  'copia copiare coprire coraggio corda corno corona corpo corpi correre corretto correggere ' +
  'corrente corridoio corrispondenza corsa corso corte cortese cortile corto cosa cose così ' +
  'coscienza costa costante costare costituire costo costruire costruzione costume creare ' +
  'creatura credere credito crema crescere crescita crisi cristallo critico croce crudo cui ' +
  'cucina cucinare cucchiaio cugino cultura culturale cuore cuori cupo cura curare curioso curva ' +
  'da dal dalla dalle dallo dagli dammi danno dare data date dati dato davanti davvero ' +
  'debole deboli decennio decidere decimo decisione dedurre defunto degno del dei della delle dello degli ' +
  'delicato delitto delusione domanda domande domani domenica denaro dente denti dentro ' +
  'denunciare depositare deposito derivare descrivere descrizione desiderio desiderare destino ' +
  'destra destro determinare dettare detto detti dette deve devo devi dobbiamo dovete devono ' +
  'di diavolo dicembre dichiarare dieci dietro difendere difesa difetto differenza differente ' +
  'difficile difficoltà diffondere digitale dignità diligenza dimenticare dimostrare dinanzi ' +
  'dio dipendere dipingere diploma direzione diretto direttore dirigere diritto ' +
  'diritti discesa discorrere discorso discutere discussione disegnare disegno disgraziato ' +
  'disordine disperato dispiacere disponibile disposizione distanza distante distendere ' +
  'distinguere distrarre distruggere disturbo dito dita ditta divano diventare diverso diversa ' +
  'diversi diverse divertire dividere divino diviso divisione dizionario documento documenti ' +
  'dodici dogana dolce dolci dolore doloroso domandare dominio ' +
  'donna donne dono dopo doppio dormire dorso dose dotare dote dottoressa dottore dove dovere ' +
  'dovrebbe dovranno dramma dritto droga dubitare dubbio duce due dunque duomo durante durare duro ' +
  'e ecc ecco ed edificio editore educazione effetto effetti efficace efficiente egli elastico ' +
  'elefante elegante eleganza eleggere elemento elementi elenco elettrico elettronico ' +
  'elevato eliminare elite elogiare emergenza emozione energia energico enfasi enorme entrare ' +
  'entrata entro entusiasmo epoca equazione equilibrio equipaggio erba erede eredità eroe ' +
  'errore errori esame esami esatto esatta esattamente esaurire escludere eseguire esempio esempi ' +
  'esercito esercizi esercizio esibire esigere esistere esistenza esito espandere esperienza ' +
  'esperto esplodere esporre esportare espressione esprimere essenza essenziale essere ' +
  'esseri essi esso essa est estate estero esterno estremo età eterno etica etichetta europa ' +
  'europeo evento evitare evocare evoluzione extra ' +
  'fa fabbrica faccia facce facile facili facilmente facoltà facciamo fanno faccio ' +
  'fame famiglia famiglie famoso fango fantasia fantastico fare faranno farebbe farei faremo ' +
  'farmacia farmaco faro farfalla farsi fase fasi fastidio fatica faticoso fatto fatti fatta fatte ' +
  'fattore fattoria fattura favore favorevole favorire fazzoletto febbraio febbre fede fedele ' +
  'felice felicità femmina fenomeno ferie ferire ferita fermo fermare ferro ferrovia festa feste ' +
  'fetta fiamma fianco fiasco fiato fibra fidarsi fiducia fiera fiero figlio figlia figli figlie ' +
  'figura figure file filare filo filosofia filtro finale finalmente finanza finché fine ' +
  'finestra fingere finire finito fino fiore fiori firma firmare fisica fisico fissare fisso ' +
  'fiume fiuto flagello flauto flebile flessione flessibile flora flotta fluido flusso ' +
  'foglia foglie foglio folla folle fondamento fondare fondo fonti fontana forma formare ' +
  'formaggio formato formazione formula formule fornire forno forse forte forti fortissimo ' +
  'fortuna fortunato forza forze fosso foto fotografia fra fracasso fragile fragola frammento ' +
  'francese francia franco frase frasi fratello frate freddo fresca fresco fretta friggere ' +
  'fronte frontiera frutto frutta frutti fuga fuggire fulmine fumare fumo funzione funzionare ' +
  'funzioni fuoco fuori furbo furia furioso futuro ' +
  'gabbia galla galleria gallo gamba gambe gancio gara garage garantire garofano gas gatto gatti ' +
  'gelato gelo geloso gemello genere generare generale generoso genio genitori genitore gennaio ' +
  'gente geografia geometria gesto gesti gestore gettare ghiaccio già giacca giallo gialla ' +
  'giardino giga gigante gioco giochi giocare gioia gioiello giornale giornalista giorno giorni ' +
  'giovane giovani gioventù giovedì girare giro gita giù giudicare giudice giudizio giugno ' +
  'giungere giurare giusto giusta giusti giuste giustizia gli globale gloria goccia godere ' +
  'gola golfo gomma gonfiare gonna governo governare grado gradino graduale grafico grafica ' +
  'grammo grande grandi grandezza grano grappolo grasso grata gratis grato grave gravità ' +
  'grazie grazioso greco gregge grido gridare grigio grigia grosso guai guancia guanto ' +
  'guardare guardia guarire guasto guerra guida guidare gusto gustoso ' +
  'ha hai hanno ho hotel ' +
  'idea idee ideale identità idioma idrogeno ieri igiene ignorare il illuminare illustrare ' +
  'immagine immagini immaginare imbarazzare imitare immediato immobile imparare impaziente ' +
  'impedire impegno impegnare impero impiegato impiegare impresa impressione imprevisto ' +
  'improvviso impulso in inaugurare incanto incarico incendio incerto inchino incidente ' +
  'inclinare includere incluso inchiostro incontrare incontro incoraggiare incredibile ' +
  'indicare indice indifferente indirizzo individuo indovinare indugio industria industriale ' +
  'inevitabile infatti infanzia inferiore infinito influenza informare informazione inganno ' +
  'ingegnere ingegno ingresso inizio iniziare innamorare innocente inoltre inquieto inserire ' +
  'insieme insistere insolito insomma installare integro integrale intelligente ' +
  'intelligenza intendere intenso intenzione interessante interessare interesse interno ' +
  'intero interpretare interrogare interrompere intervallo intervento intorno introdurre ' +
  'inutile invadere invece inventare inverno inverso investire inviare invidia invitare ' +
  'invito io ipotesi ironia irregolare isola isole isolato istante istituto istruzione italia ' +
  'italiano italiana italiani italiane ' +
  'la là labbro labbra laboratorio ladro lago laguna lama lamentare lampada lampo lanciare ' +
  'lancio lana largo larga larghezza lasciare lato lati latte lavagna lavare lavorare lavoro ' +
  'lavori le legame legare legge leggere leggero leggera leggeva leggo legno lei lento lenta ' +
  'lenzuolo leone lettera lettere letto letti lettura leva levare lezione lezioni li lì ' +
  'liberare libero libera liberi libere libertà libreria libro libri licenza lido lieve ' +
  'limite limiti limone limpido linea linee lingua lingue liquido lirica liscio lista ' +
  'lite livello lo locale logica logico lontano lontana loro lotta lottare luce luci ' +
  'lucido luglio lui lume luna lunedì lungo lunga lunghi lunghe lunghezza luogo luoghi lupa lupo ' +
  'lusso lutto ' +
  'ma macchina macchine macchia madre maestre maestra maestro maestri magari maggio maggiore ' +
  'maggioranza magico maglia mago magro mai maiale malato malattia male maledetto malgrado ' +
  'malinconia mamma mancare mancanza mandare mandorla mangiare maniera manifestare mano mani ' +
  'mantenere manto manuale mappa marca marcia marciare mare mari marea margine marinaio ' +
  'marito marmo marrone martedì martello marzo maschera maschio massa massiccio massimo ' +
  'matematica materia materiale materno matita matrimonio matrice mattina mattino matto ' +
  'maturo max mazzo me meccanico medaglia media mediamente medico medio mediocre meglio ' +
  'mela melodia membro memoria meno mensa mensile mente mentre mercato merce mercoledì ' +
  'meritare merito meraviglia mese mesi messa messaggio messo mestiere metà metallo ' +
  'metafora metodo metodi metro mettere mezzo mi mia mie miei mio migliore migliorare ' +
  'miliardo milione mille minaccia minacciare minerale minimo ministero ministro minore ' +
  'minuto minuti mira miracolo mischiare miseria mistero misura misurare mito mobile mobili ' +
  'moda modello modelli moderno modestia modo modi modulo moglie molla molle molto molta ' +
  'molti molte momento momenti monaco mondo moneta montagna montagne monte monti morale ' +
  'morbido mordere morire mormorare morte mortale mosca mossa mostrare motivo moto motore ' +
  'mouse movimento muovere muro musica musicale mutare muto mutuo ' +
  'nascere nascita nascondere naso nastro natura naturale nave navi navigare nazione ' +
  'ne né neanche nebbia necessario necessità negativo negoziare negozio nel nei nella nelle ' +
  'nello negli nemmeno nero nera neri nere nervo nessuno nessuna niente nipote no nobile ' +
  'nodo noi noia noioso nome nomi nominare non nonna nonno nord norma normale nostro nostra ' +
  'nostri nostre nota notare note notevole notizia notte notti nove novembre novecento ' +
  'novità nozione nube nudo nullo numero numeri numerico nuovo nuova nuovi nuove nutrire nuvola ' +
  'o obbligo obbedire obiettivo occasione occhio occhi occidentale occidente occorrere ' +
  'occupare oceano odiare odio odore offendere offerta offrire oggetto oggi ogni ognuno ' +
  'olio oltre ombra ombrello onda onde onesto onore opera operai operaio operazione opinione ' +
  'oppure opposto ora oramai orario orchestra ordinare ordine orecchio orecchie organo ' +
  'orgoglio orientare oriente originale origine oro ormai orologio orribile orrore orso ' +
  'orto osare ospedale ospite osservare ossigeno osso ostacolo ottimo ottobre ottanta ' +
  'ottenere otto ottuso ovale ovest ovunque ovvero ovvio ' +
  'pace pacco padre padrone paese paesi paga pagare pagina pagine paio palazzo palcoscenico ' +
  'palla pallone palma palo palpebra panca pancia pane panino panna panno panorama pantalone ' +
  'papa papà parabrezza paradiso paragone parallelo parco parecchi parete pari parigi parlare ' +
  'parola parole parte parti partecipare particolare partire partita partito parto passare ' +
  'passato passeggero passo pasta pasto patata patria pausa paura pavone pavimento paziente ' +
  'pazienza pazzo peccato pecora pedone peggio pelle pellicola pena pensare pensiero pensione ' +
  'pentola pepe per percepire perché perciò percorrere perdere perdita perdono perfetto ' +
  'perfino pericolo pericoloso periodo perla permanere permesso permettere però perplessità ' +
  'persiana persona persone personale personaggio persuadere pesante pesare pesca pesce ' +
  'peso pessimo pettine petto pezzetto pezzo pezzi piacere piacerebbe piano piani pianeta ' +
  'piangere pianoforte pianta piantare piatto piazza picchiare piccolo piccola piccoli piccole ' +
  'piede piedi piega piegare pieno piena pieni piene pietra pigliare pigro pillola pilota ' +
  'pineta pino pioggia piombo piovere pipistrello piramide piscina pista pistola pittore ' +
  'pittura più piuma piuttosto pizzico pizza placido platea plurale poca poche pochi poco ' +
  'podere poema poesia poeta poi poiché polenta polizia poliziotto pollaio pollo polmone ' +
  'polo polpa polpetta polso poltrona polvere pomeriggio pompiere ponte ponti popolo popolare ' +
  'poppa porco porgere porta portare porto portone porzione posa posare posizione posso ' +
  'possibile posta postino posto potente potere povero povertà pozzo pranzo pratica pratico ' +
  'prato preciso precisione preferire pregio prego premio prendere preparare presente ' +
  'presenza presidenza presidente pressa pressione presto prete pretendere pretto prezzo ' +
  'prigione prima primavera primo primi principale principe principio priorità ' +
  'privato privo probabilità problema problemi procedura procedere processo procurare ' +
  'prodotto produrre produzione professore profeta profilo profitto profondo programma ' +
  'progetto programmi progredire progresso proibire promessa promettere pronto pronti ' +
  'pronuncia pronunciare propaganda proporre proposito proposta proprio propria propri ' +
  'proprie prosa proseguire prossimo protagonista proteggere protesta prova provare ' +
  'provenire provincia provvisorio prudente pubblico pubblica pubblicità pugnale pugno ' +
  'pulcino pulire pulito pulizia pullman pulsante punta puntare punto punti puntino ' +
  'pupilla pure puro purpureo puzzare ' +
  'qua quaderno quadrato quadro quaggiù qualche qualcuno quale quali qualità qualsiasi ' +
  'quando quanto quanti quanta quante quaranta quasi quassù quattordici quattro quei ' +
  'quel quella quelle quelli quello quercia querela questi questo questa queste ' +
  'qui quiete quindi quindici quinto quota quotidiano ' +
  'rabbia raccogliere racconto raccomandare radice radio radunare raffreddore ragazzo ' +
  'ragazza ragazzi ragazze raggio ragionamento ragione ragionare rallegrare rame ramo ' +
  'rana rapido rapida rapidamente rapporto raro rasoio rassomigliare rata ratto razza ' +
  're reagire reale realtà realizzare reato recente recitare reclamare riconoscere ' +
  'riconoscimento record recuperare redigere reddito regalo reggere regina regione ' +
  'registrare regola regolare relazioni relazione religione remo remoto rendere rendita ' +
  'reparto replicare repubblica resistere respirare respiro responsabile responsabilità ' +
  'restare resto rete retto retta rettangolo riassumere ribaltare ricambiare ricavare ' +
  'ricchezza ricco ricerca ricercare ricevere ricetta ricevitore richiamare richiedere ' +
  'ricominciare ricordare ricordo ricorrere ricreazione ridere ridurre ' +
  'riempire rientrare riferire riflettere riflessione riforma rifugio riga righe riguardo ' +
  'riguardare rilassare rilasciare rileggere rilevare rimandare rimanere rimasto rimedio ' +
  'rimorchio rimprovero rinascere ringraziare rinnovare rinunciare riparare ripartire ' +
  'ripassare ripensare ripetere riposare riposo riprendere ripresa risalire riscaldamento ' +
  'rischiare rischio riscuotere riserva risolvere risorsa risparmiare rispetto rispettare ' +
  'risplendere rispondere risposta risparmio risultare risultato ritardare ritardo ' +
  'ritenere ritirare ritmo ritorno tornare ritrovare ritto riunione riunire riuscire ' +
  'riva rivalità rivelare rivedere rivendicare riverire rivestire rivista rivolgere ' +
  'rivoluzione roba robusto roccia rodere roma romanzo rompere ronda rondine rosa rosario ' +
  'rosso rossa rossi rosse rotta rotto rotondo rovesciare rovina rubare rubinetto ' +
  'ruggine rumore ruota ruote rurale russo rustico ruvido ' +
  'sa sabato sabbia sacco sacerdote sacrificio saggio saggezza sai sala salame salario ' +
  'salato saldare saldo sale salire salita salmone salotto salsa saltare salto salubre ' +
  'salutare saluto salvare salvo sangue sano santa santo sapone sapore sapere sardo ' +
  'sarta sarto sasso satellite soddisfare scala scalare scaldare scalo scambio scappare ' +
  'scarpa scarpe scarto scatola scattare scatto scavare scegliere scelta scendere ' +
  'scena scenario schiena schiera schierare schiocco schiuma schivo sci ' +
  'scienza scienze scientifico scimmia scintilla sciocco sciogliere sciopero scivolare ' +
  'scolaro scolare scolpire scomparire scommessa scommettere scomodo sconfiggere ' +
  'scontare sconto scontro sconosciuto scopa scoprire scoperta scopo scorrere scorta ' +
  'scorza scossa scotere scrivere scritto scrittore scrittura scrivendo scuro scuola ' +
  'scuole scusa scusare sdraiare se sé sebbene secco seconda secondo sede sedere ' +
  'sedia sedici sedurre segale segnare segnale segno seguire seguito seguente selva ' +
  'semaforo sembrare sembra seme semplice semplici semplicemente sempre senato senso ' +
  'sentenza sentiero sentimento sentire senza separare sera serate sereno seria serie ' +
  'serio serpente serrare servo servire servizio sessanta sesso seta sete sette ' +
  'settembre settimana settimane settimo settore severo sfidare sfida sfilare sfiorare ' +
  'sfogare sfogliare sfondo sforzo sfruttare sfuggire sgabello sguardo si sì sia siamo ' +
  'siano sicuro sicura sicuri sicurezza siepe siero sigaretta sigillo sigla significato ' +
  'significare signora signore signori silenzio silhouette sillaba simbolo simboli ' +
  'simile simili simmetria simpatico sinagoga sincero sindacato sindaco ' +
  'singolare singolo sinistro sinonimo sintesi sintomo sistema sistemare situazione ' +
  'slancio slitta smaltire smarrimento smettere smontare snello so social sociale ' +
  'società socio soddisfatto soffermare soffiare soffitto soffrire sognare sogno ' +
  'solamente solare solco soldato sole soli solo sola solido solitario solito sollevare ' +
  'sollievo soltanto soluzione somigliare somma sommare sommo sonno sono sopra ' +
  'soprattutto sopravvivere sorcio sordo sorella sorelle sorgere sorpasso sorprendere ' +
  'sorpresa sorridere sorriso sorte sortire sospendere sospetto sospirare sospiro ' +
  'sosta sostare sostenere sostanza sostituire sotto sottile sottrarre sovrano spazio ' +
  'spada spalla spalle spandere spargere sparire sparo spaventare spavento spazzare ' +
  'spazzola specchio speciale specie spedire spegnere spendere sperare speranza spesa ' +
  'spesso spessore spettacolo spettatore spezzare spia spiaggia spianare spiare spicchio ' +
  'spiegare spiga spina spingere spinta spirito splendido splendere spogliare sponda ' +
  'spontaneo sporco sport sportello sposa sposare sposo sprecare spremere ' +
  'spronare spruzzare spugna spuma spuntare squadra squadrare squillo stabile stabilire ' +
  'stadio staffa stagione stampare stampa stanco stanza stanze stare stato stati stata ' +
  'state statua stazione stelle stella stemma stendere stento steppa sterzo stesso ' +
  'stessa stessi stesse stile stima stimare stipite stirpe sto stoffa stomaco stoppa ' +
  'storia storie storico storno storto straccio strada strade strage straniero strano ' +
  'straordinario strappare strato strega stregone stretta stretto stridere strillo ' +
  'stringere striscia strofinare strumento struttura studiare studio studi studente ' +
  'stufa stupendo stupido stupire stuzzicare su subito succedere successo succhiare ' +
  'succo sud sudare suddividere sufficiente suggerire sugo sul sui sulla sulle sullo ' +
  'sugli suocera suocero suola suolo suonare suono superare superbo superficie ' +
  'superiore superstite supplemento supplicare supporre supremo surgelato sussidio ' +
  'sussurrare sveglia svegliare svelare svelto svenire sventura sviluppare sviluppo ' +
  'svolgere svolta ' +
  'tabacco tabella taccagno tacco tacere taglio tagliare tale tali tallone talora talpa ' +
  'tamburo tana tangibile tanti tanto tappa tappeto tappo tardi tardo targa tariffa ' +
  'tartaruga tasca tasso tastiera tasto tavolo tavola tavoletta tazza teatro tecnica ' +
  'tecnico tedesco tela telefono telefonare telegrafo telegramma tema temi temere ' +
  'tempera temperatura tempesta tempio tempo tempi temporale tenda tendenza tendere ' +
  'tenebra tenere tenente tenero tennis tenore tensione tentare tentativo teologia ' +
  'teorema teoria tepore terapia termine termini termo terra terrazzo terremoto ' +
  'terreno terribile territorio terzo terza testa testi testo tetto tevere ti ' +
  'tiepido tifo tigre timbro timido timone timore tingere tinta tipico tipo tipi tirare ' +
  'tiro titolo titoli tizio toccare togliere tollerare tomba tomo tonaca tondo tono ' +
  'topolino topo torbido torchio torcia tordo tormento tornare tornio toro torre torta ' +
  'torto torvo toscana tosse tossico tosto totale totalmente tovaglia tra traboccare ' +
  'traccia tracciare tradimento tradire tradizione tradurre traffico tragedia tragico ' +
  'traguardo trainare tralasciare tram tramonto tranne tranquillo transito trappola ' +
  'trarre trascorrere trascurare trasferire trasformare trasformazione trasmissione ' +
  'trasparente trasporto trattare tratto trattoria trauma traversare tre trebbia tregua ' +
  'tremare tremendo treno trenta treppiede tribolo tribunale tributo tricolore trionfo ' +
  'triplo triste tristezza tritare trivio trofeo tromba tronco trono troppo trota ' +
  'trovare trovato tu tua tue tuo tuoi tuffo tumulto tunnel tuono turba turbare turbo ' +
  'turco turismo turista turno tutela tutto tutta tutti tutte tuttavia ' +
  'ubbidire ubriaco uccello uccidere udire udienza uditore ufficiale ufficio uguale ' +
  'ugualmente ulivo ultimo ultima ultimi ultime umano umido umile umore un una uno ' +
  'undici unghia unico unica unici uniche uniforme unione unire unità unito universale ' +
  'università universo uomo uomini uovo uova uragano urbano urgenza urlare urlo urtare ' +
  'urto usare uso usignolo uscire uscita uscio utente utile utilità utilizzare uva ' +
  'va vacanza vacca vago vai valere valigia valle valore valori valuta valutare ' +
  'valvola vampa vanga vangeli vano vanto vapore varare varcare varco variabile variare ' +
  'vario varia vari varie vasca vaso vasto vecchia vecchio vecchi vedere vedova vedovo ' +
  'veduta vegetale veicolo vela veleno veloce velocità velo velluto vena vendemmia ' +
  'vendere vendita vendetta venerdì venire vento venti ventre ventura venturo vera ' +
  'veramente veranda verbo verde verdi verdura vergine vergogna verifica verificare ' +
  'verità verme vernice vero verso veruno vescovo vespa vespro vestire vestito veste ' +
  'vetrina vetro vetta vettura vezzoso vi via viadotto viaggiare viaggio viale viandante ' +
  'vibrare vicenda vicinanza vicino vicina vicini vicine vicolo video videocamera ' +
  'viene vieni vietare vigile vigilia vigliacco vigna vigore vile villa villaggio ' +
  'vincere vincita vino viola violento violino viottolo vipera virgola virtù visibile ' +
  'visione visita visitare viso vista visto vita vitale vite vitello vitto vittoria ' +
  'viva vivace vivere vivo vivono viziato vizio vocabolario vocazione voce voci voglia ' +
  'voglio voi volano volare volante volere volgere volo volontà volpe volta volte ' +
  'voltare volto volume votare voto vuoto ' +
  'zaino zampa zanzara zappa zattera zebra zero zia zio zitto zoccolo zolfo zolla zona zone zucchero zuppa ' +
  'è può cioè perché poiché perche cioe gia piu puo cosi finche poiche citta caffe ' +
  'about above across after again against almost alone along already also always among another answer ' +
  'any around away back balance because become been before began begin behind being below between ' +
  'beyond black blue board body book both box bring build built business call came care carry case ' +
  'catch cause center change chart check child children city class clear close code color come common ' +
  'complete consider contain continue control copy could count country course cover create cross ' +
  'dark data day decide deep design detail develop different direct distance divide doctor does done ' +
  'door down draw dream drive drop during each early earth east easy edge effect eight either else ' +
  'enough enter equal error even evening ever every example expect experience explain express eye ' +
  'face fact factor fail fall family far fast father feel feet field fight figure fill final find ' +
  'fine finger finish fire first fish five floor flow follow food foot force forest forget form ' +
  'found four free fresh friend from front full function game garden gave general get girl give ' +
  'glass global good government graph great green ground group grow guess guide half hand happen ' +
  'hard have head hear heart heat heavy held hello help here high history hold home hope horse ' +
  'hour house however huge human hundred idea image important include increase index inside instead ' +
  'interest into iron island issue item keep kept kind king knew know land language large last late ' +
  'later laugh lead learn least leave left length less letter level life light like line list listen ' +
  'little live local long look lost love lower machine made main make many map mark market match ' +
  'math matter mean measure meet member memory method middle might mile mind minute miss model ' +
  'modern moment money month moon more morning most mother motion mountain mouse mouth move much ' +
  'music must name nation natural nature near necessary need never next night nine north note notes ' +
  'nothing notice noun number object observe obtain occur ocean offer office often once only open ' +
  'order other ought over page paint pair paper paragraph parent part pass past path pattern pause ' +
  'peace pen pencil people perhaps period person picture piece place plain plan plane planet plant ' +
  'play please point poor popular position possible power practice prepare present press pretty ' +
  'price print probably problem process produce product program project proof proper protect provide ' +
  'public pull purpose push put question quick quite race radio rain raise ran range rate reach read ' +
  'ready real reason receive record red region regular relation remember repeat reply report ' +
  'represent require rest result return rich ride right ring rise river road rock roll room root ' +
  'round rule run safe said sail salt same sand save saw say scale school science score sea search ' +
  'season seat second section see seem seen self sell send sense sent sentence separate serve set ' +
  'seven several shape share sharp sheet shelf shell shine ship shoe shop short should shoulder ' +
  'shout show shown side sight sign signal silent silver similar simple since sing single sister sit ' +
  'six size skill skin sleep slight slow small smell smile snow social soft soil sold soldier solve ' +
  'some someone something sometimes son song soon sorry sort sound south space speak special speed ' +
  'spell spend spoke spot spread spring square stage stand standard star start state statement ' +
  'station stay steady steam steel step stick still stone stood stop store story straight strange ' +
  'stream street strength stretch strike string strong structure student study stuff style subject ' +
  'substance subtle success such sudden suffer sugar suggest suit summer sun supply support suppose ' +
  'sure surface surprise sweet swim symbol system table tablet tail take talk tall teach team tell ' +
  'ten term test text than thank that their them then there these they thick thin thing think third ' +
  'this those though thought thousand three through throw thus tied time tiny today together told ' +
  'tomorrow tone tongue tonight too took tool top total touch toward town track trade train travel ' +
  'tree triangle trick tried trip trouble true trust truth try turn twelve twenty twice two type ' +
  'under unit until upon use usual value various verb very view village visit voice wait walk wall ' +
  'want warm was wash watch water wave way wear weather week weight well went were west what wheel ' +
  'when where whether which while white who whole whom whose why wide wife wild will win wind ' +
  'window winter wire wise wish with within without woman women wonder wood word words work world ' +
  'would write written wrong wrote yard year yellow yes yet you young your zero';

const LEXICON_WORDS: ReadonlySet<string> = new Set(
  RAW_WORDS.trim().split(/\s+/).filter(Boolean),
);

const ITALIAN_ELISION_PREFIX_RE = /^(?:l|d|c|s|m|t|v|n|gl|un|dell|all|nell|sull|dall|quell|quest|bell|buon|sant|qual|po|tutt|nessun|ciascun|dov|com|anch|quant|ch|nient)['’]/i;

function hasWordInDictionaries(word: string, extraWords?: ReadonlySet<string>): boolean {
  if (LEXICON_WORDS.has(word)) return true;
  if (extraWords?.has(word)) return true;
  return false;
}

/**
 * Checks whether a single word token (or its stem after a common Italian elision)
 * exists in the built-in zero-cost IT/EN dictionary or optional personal lexicon.
 */
export function isKnownLexiconWord(rawWord: string, extraWords?: ReadonlySet<string>): boolean {
  const cleaned = rawWord
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/^[^a-zàáèéìíòóùú]+|[^a-zàáèéìíòóùú]+$/g, '');
  if (!cleaned) return false;
  if (hasWordInDictionaries(cleaned, extraWords)) return true;
  const stripped = cleaned.replace(ITALIAN_ELISION_PREFIX_RE, '');
  if (stripped && stripped !== cleaned && hasWordInDictionaries(stripped, extraWords)) return true;
  return false;
}

const HIGH_FREQ_BIGRAMS: ReadonlySet<string> = new Set([
  'la', 'le', 'li', 'lo', 'al', 'el', 'il', 'ol', 'ul',
  'ra', 're', 'ri', 'ro', 'ru', 'ar', 'er', 'ir', 'or', 'ur',
  'ta', 'te', 'ti', 'to', 'tu', 'at', 'et', 'it', 'ot', 'ut',
  'na', 'ne', 'ni', 'no', 'nu', 'an', 'en', 'in', 'on', 'un',
  'ca', 'ce', 'ci', 'co', 'cu', 'ch', 'ac', 'ec', 'ic', 'oc',
  'ma', 'me', 'mi', 'mo', 'mu', 'am', 'em', 'im', 'om', 'um',
  'pa', 'pe', 'pi', 'po', 'pu', 'ap', 'ep', 'ip', 'op', 'pr',
  'sa', 'se', 'si', 'so', 'su', 'as', 'es', 'is', 'os', 'us', 'st', 'sc', 'sp',
  'da', 'de', 'di', 'do', 'du', 'ad', 'ed', 'id', 'od',
  'va', 've', 'vi', 'vo', 'av', 'ev', 'iv', 'ov',
  'fa', 'fe', 'fi', 'fo', 'fu', 'fr',
  'ga', 'ge', 'gi', 'go', 'gu', 'gh', 'gl', 'gn',
  'ba', 'be', 'bi', 'bo', 'bu', 'br',
  'za', 'ze', 'zi', 'zo', 'zz',
  'qu', 'ua', 'ue', 'ui', 'uo', 'ia', 'ie', 'io', 'iu', 'ai', 'ei', 'oi', 'au', 'eu',
  'tr', 'cr', 'gr', 'dr', 'pl', 'tt', 'ss', 'll', 'mm', 'nn', 'pp', 'rr', 'cc', 'bb', 'gg',
  'th', 'he', 'nd', 'ou', 'wo', 'rl', 'ld', 'oo', 'ee', 'ea', 'sh', 'wh', 'ng', 'ck',
  'cà', 'là', 'nt', 'ns', 'nc', 'mp', 'mb',
]);

const AWKWARD_BIGRAMS: ReadonlySet<string> = new Set([
  'qx', 'qz', 'jq', 'jx', 'jz', 'vx', 'zx', 'xz', 'pq', 'qp', 'bq', 'qb', 'kq', 'qk',
  'wx', 'xw', 'wv', 'vw', 'cx', 'xc', 'mx', 'xm', 'nx', 'xn', 'tx', 'xt',
]);

const CORE_FREQ_BONUS: Readonly<Record<string, number>> = {
  casa: 0.026,
  ciao: 0.024,
  come: 0.022,
  bene: 0.020,
  sole: 0.020,
  mano: 0.020,
  tutto: 0.020,
  perché: 0.024,
  perche: 0.022,
  uno: 0.020,
  due: 0.020,
  tre: 0.020,
  il: 0.020,
  li: 0.018,
  al: 0.018,
  lo: 0.016,
  libro: 0.020,
  linea: 0.020,
};

function isLowerLetter(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) return true;
  return (
    ch === 'à' ||
    ch === 'á' ||
    ch === 'è' ||
    ch === 'é' ||
    ch === 'ì' ||
    ch === 'í' ||
    ch === 'ò' ||
    ch === 'ó' ||
    ch === 'ù' ||
    ch === 'ú'
  );
}

function isUpperLetter(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  if (code >= 65 && code <= 90) return true;
  return (
    ch === 'À' ||
    ch === 'Á' ||
    ch === 'È' ||
    ch === 'É' ||
    ch === 'Ì' ||
    ch === 'Í' ||
    ch === 'Ò' ||
    ch === 'Ó' ||
    ch === 'Ù' ||
    ch === 'Ú'
  );
}

interface BeamPath {
  glyphs: string[];
  cost: number;
}

/**
 * Decodes the globally optimal character sequence across a word's character slots
 * using beam search over top shape candidates, Italian/English bigram transitions,
 * and exact common-word lexicon evidence, with strict shape-deviation bounds.
 */
export function decodeWordFromCandidates(
  slotCandidates: ReadonlyArray<ReadonlyArray<OfflineGlyphGuess>>,
  rawBest: readonly string[],
  extraWords?: ReadonlySet<string>,
): string[] {
  const n = slotCandidates.length;
  if (n < 2 || n > 28) return [...rawBest];

  // Keep only candidate letters close enough to the shape winner so we never hallucinate unrelated words
  const prunedPerSlot: OfflineGlyphGuess[][] = slotCandidates.map((cands, idx) => {
    const fallbackGlyph = rawBest[idx] ?? '';
    if (cands.length === 0) {
      return fallbackGlyph
        ? [{ glyph: fallbackGlyph, role: 'x_height', score: 0.22 }]
        : [];
    }
    const topScore = cands[0].score;
    const kept: OfflineGlyphGuess[] = [];
    for (const c of cands) {
      if (c.score <= topScore + 0.115 && c.score <= 0.305) {
        kept.push(c);
      }
      if (kept.length >= 4) break;
    }
    if (kept.length === 0) kept.push(cands[0]);
    return kept;
  });

  if (prunedPerSlot.some((p) => p.length === 0)) {
    return [...rawBest];
  }

  // Do not alter math/symbolic clusters containing operators or unambiguous numbers
  // Trailing sentence punctuation (? or !) after letters is prose, not math
  const hasOperator = rawBest.some((g, idx) => {
    if (/[=+\-*/()∫]/.test(g)) return true;
    if ((g === '?' || g === '!') && idx !== rawBest.length - 1) return true;
    return false;
  });
  const hasUnambiguousDigit = prunedPerSlot.some(
    (slot, idx) =>
      /[0-9]/.test(rawBest[idx] ?? '') &&
      !slot.some((c) => isLowerLetter(c.glyph) || isUpperLetter(c.glyph)),
  );
  const digitCount = rawBest.filter((g) => /[0-9]/.test(g)).length;
  if (hasOperator || hasUnambiguousDigit || digitCount >= 2) {
    return [...rawBest];
  }

  const BEAM_W = 24;
  let beam: BeamPath[] = prunedPerSlot[0].map((c) => ({
    glyphs: [c.glyph],
    cost: c.score,
  }));

  for (let i = 1; i < n; i++) {
    const nextBeam: BeamPath[] = [];
    for (const path of beam) {
      const prevChar = path.glyphs[path.glyphs.length - 1];
      const prevLower = prevChar.toLowerCase();
      for (const cand of prunedPerSlot[i]) {
        const curLower = cand.glyph.toLowerCase();
        const bg = prevLower + curLower;

        let stepCost = cand.score;
        if (HIGH_FREQ_BIGRAMS.has(bg)) {
          stepCost -= 0.014;
        } else if (AWKWARD_BIGRAMS.has(bg)) {
          stepCost += 0.038;
        }

        // Gentle preference for keeping consistent lowercase mid-word
        if (isLowerLetter(prevChar) && isUpperLetter(cand.glyph)) {
          stepCost += 0.032;
        }

        nextBeam.push({
          glyphs: [...path.glyphs, cand.glyph],
          cost: path.cost + stepCost,
        });
      }
    }
    nextBeam.sort((a, b) => a.cost - b.cost);
    beam = nextBeam.slice(0, BEAM_W);
  }

  // Score full word lexicon matches on final beam paths
  let bestPath = beam[0];
  let bestFinalCost = Infinity;
  for (const path of beam) {
    const wordLower = path.glyphs.join('').toLowerCase();
    let finalCost = path.cost;
    if (isKnownLexiconWord(wordLower, extraWords)) {
      // Scale confidence reward with word length (stronger on 3+ letter words)
      finalCost -= wordLower.length >= 4 ? 0.088 : 0.056;
      finalCost -= CORE_FREQ_BONUS[wordLower] ?? 0;
    }
    // Slight penalty for mixed case like cAsa
    let hasLower = false;
    let midCaps = 0;
    for (let k = 0; k < path.glyphs.length; k++) {
      const g = path.glyphs[k];
      if (!hasLower && isLowerLetter(g)) hasLower = true;
      if (k > 0 && isUpperLetter(g)) midCaps++;
    }
    if (hasLower && midCaps > 0) {
      finalCost += midCaps * 0.045;
    }
    if (finalCost < bestFinalCost) {
      bestFinalCost = finalCost;
      bestPath = path;
    }
  }

  return bestPath ? bestPath.glyphs : [...rawBest];
}
