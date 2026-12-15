import { asset, loadBuffer, loadJson, setAssetBase } from './assets.js';
import { AudioEngine } from './audio.js';
import { audioPlan, buildFnfc, exportChart, exportMetadata, fileNames, newSong, normalizeChart, normalizeMetadata, readChartFile, readFnfc, slug } from './chart.js';
import { Editor, SNAPS } from './editor.js';
import { exportPsych } from './export.js';
import { Grid } from './grid.js';
import { Panels } from './panels.js';
import { Playtest } from './playtest.js';
import { announcePicker, pickerOpener, playInFnf, sendToOpener } from './fnf.js';
import { buildMenus, closeDialog, confirmDialog, dialogOpen, download, el, formatTime, openDialog, toast } from './ui.js';

const AUTOSAVE_KEY = 'chart-editor-autosave';
const SETTINGS_KEY = 'chart-editor-settings';
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const DEFAULT_SETTINGS = { hitsoundPlayer: true, hitsoundOpponent: true, metronome: false, editorSounds: true, sfxVolume: 0.6, waveform: true, minimap: true, followPlayhead: true, downscrollPlaytest: false, botplay: false };

const params = new URLSearchParams(location.search);
if (params.get('assets')) setAssetBase(params.get('assets'));

class App {
  constructor(library) {
    this.library = library;
    this.settings = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_KEY) };
    this.editor = new Editor();
    this.audio = new AudioEngine();
    this.audio.setSfxVolume(this.settings.sfxVolume);
    this.grid = new Grid(document.getElementById('grid'), this.editor, this.audio, library);
    this.grid.showWaveform = this.settings.waveform;
    this.grid.showMinimap = this.settings.minimap;
    this.panels = new Panels(this);
    this.playtest = new Playtest(this);
    this.scheduledUntil = 0;
    this.lastBeat = -1;
    this.lastUi = 0;
    this.autosaveTimer = 0;
    this.files = {};
    this.buildMenus();
    this.bindPlaybar();
    this.bindEditor();
    this.bindKeys();
    this.bindFiles();
    this.updateDifficultyList();
    this.updateTitle();
    requestAnimationFrame((time) => this.frame(time));
  }

  async start() {
    const songParam = params.get('song');
    if (songParam && this.library.songs.some((song) => song.id === songParam)) {
      await this.openLibrarySong(songParam, params.get('variation') || 'default');
      if (params.get('difficulty')) this.editor.setDifficulty(params.get('difficulty'));
      return;
    }
    this.showWelcome();
  }

  setSetting(key, value) {
    this.settings[key] = value;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {}
    if (key === 'sfxVolume') this.audio.setSfxVolume(value);
    if (key === 'waveform') this.grid.showWaveform = value;
    if (key === 'minimap') this.grid.showMinimap = value;
    this.grid.dirty = true;
  }

  sound(name, volume = 1) {
    if (!this.settings.editorSounds) return;
    this.audio.ensure();
    this.audio.sound(name, volume);
  }

  buildMenus() {
    const editor = this.editor;
    const check = (key) => () => Boolean(this.settings[key]);
    const flip = (key) => () => {
      this.setSetting(key, !this.settings[key]);
      this.panels.refresh(['audio']);
    };
    buildMenus(document.getElementById('menus'), [
      {
        label: 'File',
        items: () => [
          { label: 'New Chart…', shortcut: 'Ctrl+N', run: () => this.newChartDialog() },
          { label: 'Open Song Library…', run: () => this.showWelcome() },
          { label: 'Open Files…', shortcut: 'Ctrl+O', run: () => this.pickFiles() },
          '-',
          { label: 'Save as .fnfc', shortcut: 'Ctrl+S', run: () => this.saveFnfc() },
          { label: 'Export Chart JSON', run: () => this.exportJson('chart') },
          { label: 'Export Metadata JSON', run: () => this.exportJson('metadata') },
          { label: 'Export Psych Engine JSON', run: () => this.exportPsychJson() },
          '-',
          { label: 'Restore Backup', disabled: () => !readJson(AUTOSAVE_KEY), run: () => this.restoreBackup() }
        ]
      },
      {
        label: 'Edit',
        items: () => [
          { label: editor.undoStack.length ? `Undo ${editor.undoStack.at(-1).label}` : 'Undo', shortcut: 'Ctrl+Z', disabled: () => !editor.undoStack.length, run: () => this.command('undo') },
          { label: editor.redoStack.length ? `Redo ${editor.redoStack.at(-1).label}` : 'Redo', shortcut: 'Ctrl+Y', disabled: () => !editor.redoStack.length, run: () => this.command('redo') },
          '-',
          { label: 'Cut', shortcut: 'Ctrl+X', run: () => this.command('cut') },
          { label: 'Copy', shortcut: 'Ctrl+C', run: () => this.command('copy') },
          { label: 'Paste at Playhead', shortcut: 'Ctrl+V', run: () => this.command('paste') },
          { label: 'Delete', shortcut: 'Delete', run: () => this.command('delete') },
          '-',
          { label: 'Select All', shortcut: 'Ctrl+A', run: () => editor.selectAll() },
          { label: 'Select None', shortcut: 'Ctrl+D', run: () => editor.selectNone() },
          { label: 'Select Player Notes', run: () => editor.select(editor.notes.filter((note) => note.d % 8 < 4)) },
          { label: 'Select Opponent Notes', run: () => editor.select(editor.notes.filter((note) => note.d % 8 >= 4)) },
          '-',
          { label: 'Flip Sides', shortcut: 'F', run: () => this.command('flip') },
          { label: 'Mirror Lanes', shortcut: 'M', run: () => this.command('mirror') },
          { label: 'Snap Selection to Grid', run: () => editor.quantizeSelection() },
          { label: 'Longer Holds', shortcut: 'E', run: () => this.command('sustainUp') },
          { label: 'Shorter Holds', shortcut: 'Q', run: () => this.command('sustainDown') }
        ]
      },
      {
        label: 'View',
        items: () => [
          { label: 'Waveform', checked: check('waveform'), run: flip('waveform') },
          { label: 'Song Overview', checked: check('minimap'), run: flip('minimap') },
          { label: 'Toolbox', checked: () => !document.querySelector('.workspace').classList.contains('toolbox-hidden'), run: () => this.toggleToolbox() },
          '-',
          { label: 'Zoom In', shortcut: '+', run: () => this.zoomBy(1.25) },
          { label: 'Zoom Out', shortcut: '-', run: () => this.zoomBy(0.8) },
          { label: 'Reset Zoom', run: () => this.setZoom(1) },
          '-',
          ...SNAPS.map((snap, index) => ({ label: `Snap 1/${snap}`, checked: () => editor.snapIndex === index, run: () => this.setSnap(index) }))
        ]
      },
      {
        label: 'Audio',
        items: () => [
          { label: this.audio.playing ? 'Pause' : 'Play', shortcut: 'Space', run: () => this.togglePlay() },
          '-',
          { label: 'Player Hitsounds', checked: check('hitsoundPlayer'), run: flip('hitsoundPlayer') },
          { label: 'Opponent Hitsounds', checked: check('hitsoundOpponent'), run: flip('hitsoundOpponent') },
          { label: 'Metronome', checked: check('metronome'), run: flip('metronome') },
          { label: 'Editor Sounds', checked: check('editorSounds'), run: flip('editorSounds') },
          '-',
          { label: 'Load Instrumental…', run: () => this.pickAudio('instrumental') },
          { label: 'Load Player Vocals…', run: () => this.pickAudio('player') },
          { label: 'Load Opponent Vocals…', run: () => this.pickAudio('opponent') },
          '-',
          ...SPEEDS.map((speed) => ({ label: `Speed ${speed}x`, checked: () => this.audio.rate === speed, run: () => this.setSpeed(speed) }))
        ]
      },
      {
        label: 'Test',
        items: () => [
          { label: 'Playtest from Playhead', shortcut: 'Enter', run: () => this.startPlaytest(false) },
          { label: 'Playtest from Start', shortcut: 'Shift+Enter', run: () => this.startPlaytest(true) },
          { label: this.fnfOpener ? 'Play in Test Song (send chart)' : 'Playtest in FNF (Test Song)', run: () => this.playInFnf() },
          '-',
          { label: 'Botplay', checked: check('botplay'), run: flip('botplay') },
          { label: 'Downscroll', checked: check('downscrollPlaytest'), run: flip('downscrollPlaytest') }
        ]
      },
      {
        label: 'Help',
        items: () => [
          { label: 'Controls', shortcut: 'F1', run: () => this.showGuide() },
          { label: 'MultiSlice on GitHub', run: () => window.open('https://github.com/MultiSliceCrew/MultiSlice', '_blank', 'noopener') },
          { label: 'Chart Editor Source', run: () => window.open('https://github.com/MultiSliceCrew/ChartEditorWeb', '_blank', 'noopener') }
        ]
      }
    ]);
    document.getElementById('brand').addEventListener('click', () => this.showWelcome());
    document.getElementById('toolbox-toggle').addEventListener('click', () => this.toggleToolbox());
  }

  toggleToolbox() {
    const workspace = document.querySelector('.workspace');
    if (matchMedia('(max-width: 900px)').matches) workspace.classList.toggle('toolbox-open');
    else workspace.classList.toggle('toolbox-hidden');
    setTimeout(() => this.grid.resize(), 220);
  }

  bindPlaybar() {
    const snap = document.getElementById('snap');
    snap.replaceChildren(...SNAPS.map((value, index) => el('option', { value: index, text: `1/${value}` })));
    snap.value = String(this.editor.snapIndex);
    snap.addEventListener('change', () => this.setSnap(Number(snap.value)));
    const speed = document.getElementById('speed');
    speed.replaceChildren(...SPEEDS.map((value) => el('option', { value, text: `${value}x` })));
    speed.value = '1';
    speed.addEventListener('change', () => this.setSpeed(Number(speed.value)));
    const zoom = document.getElementById('zoom');
    zoom.addEventListener('input', () => this.setZoom(Number(zoom.value)));
    const seek = document.getElementById('seek');
    seek.addEventListener('input', () => {
      const length = this.songLength();
      this.seekToMs((Number(seek.value) / 1000) * length);
    });
    for (const button of document.querySelectorAll('[data-command]')) button.addEventListener('click', () => this.command(button.dataset.command));
    document.getElementById('difficulty').addEventListener('change', (event) => this.editor.setDifficulty(event.target.value));
  }

  bindEditor() {
    const editor = this.editor;
    editor.addEventListener('change', () => {
      this.grid.dirty = true;
      this.updateTitle();
      this.updateDifficultyList();
      this.panels.refresh();
      this.queueAutosave();
    });
    editor.addEventListener('history', (event) => {
      toast(event.detail.label);
      this.sound('undo', 0.6);
    });
    editor.addEventListener('selection', () => {
      this.grid.dirty = true;
      this.panels.refresh(['notes', 'events']);
    });
    editor.addEventListener('difficulty', () => this.panels.refresh());
    editor.addEventListener('load', () => {
      this.grid.setScroll(0);
      this.audio.seek(0);
      this.updateDifficultyList();
      this.panels.refresh();
    });
    this.grid.addEventListener('scroll', (event) => this.scrollTo(event.detail));
    this.grid.addEventListener('zoom', () => (document.getElementById('zoom').value = String(this.grid.zoom)));
    this.grid.addEventListener('sound', (event) => this.sound(event.detail, 0.5));
    this.grid.addEventListener('pick', (event) => {
      if (editor.isEvent(event.detail)) {
        if (this.panels.tab !== 'events') this.panels.show('events');
        else this.panels.refresh(['events']);
      } else if (this.panels.tab === 'events') this.panels.show('notes');
      else this.panels.refresh(['notes']);
    });
    this.grid.addEventListener('open', (event) => {
      editor.select([event.detail]);
      this.panels.show(editor.isEvent(event.detail) ? 'events' : 'notes');
      this.openToolboxOnMobile();
    });
    this.grid.addEventListener('character', (event) => this.characterDialog(event.detail));
    this.grid.addEventListener('eventKind', () => {
      this.panels.show('events');
      this.openToolboxOnMobile();
    });
    this.audio.addEventListener('state', () => {
      document.getElementById('play').textContent = this.audio.playing ? '⏸' : '▶';
      this.scheduledUntil = this.audio.time;
    });
    this.audio.addEventListener('tracks', () => {
      for (const name of ['instrumental', 'player', 'opponent']) this.grid.setWaveform(name, this.audio.tracks[name].buffer);
      this.panels.refresh(['audio']);
    });
  }

  openToolboxOnMobile() {
    if (matchMedia('(max-width: 900px)').matches) document.querySelector('.workspace').classList.add('toolbox-open');
  }

  bindKeys() {
    window.addEventListener('keydown', (event) => {
      if (this.playtest.active) return;
      if (event.key === 'F1') {
        event.preventDefault();
        this.showGuide();
        return;
      }
      if (dialogOpen()) return;
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable) && target.type !== 'range' && target.type !== 'checkbox') return;
      const ctrl = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const handled = () => event.preventDefault();
      if (ctrl) {
        if (key === 'z' && event.shiftKey) return handled(), this.command('redo');
        if (key === 'z') return handled(), this.command('undo');
        if (key === 'y') return handled(), this.command('redo');
        if (key === 'c') return handled(), this.command('copy');
        if (key === 'x') return handled(), this.command('cut');
        if (key === 'v') return handled(), this.command('paste');
        if (key === 'a') return handled(), this.editor.selectAll();
        if (key === 'd') return handled(), this.editor.selectNone();
        if (key === 's') return handled(), this.saveFnfc();
        if (key === 'o') return handled(), this.pickFiles();
        if (key === 'n') return handled(), this.newChartDialog();
        return;
      }
      switch (event.key) {
        case ' ':
          handled();
          this.togglePlay();
          break;
        case 'Enter':
          handled();
          this.startPlaytest(event.shiftKey);
          break;
        case 'ArrowUp':
        case 'w':
        case 'W':
          handled();
          this.stepBy(event.shiftKey ? -this.measureSteps() : -this.editor.snapSteps);
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          handled();
          this.stepBy(event.shiftKey ? this.measureSteps() : this.editor.snapSteps);
          break;
        case 'ArrowLeft':
          handled();
          this.setSnap(this.editor.snapIndex - 1);
          break;
        case 'ArrowRight':
          handled();
          this.setSnap(this.editor.snapIndex + 1);
          break;
        case 'PageUp':
          handled();
          this.command('backMeasure');
          break;
        case 'PageDown':
          handled();
          this.command('forwardMeasure');
          break;
        case 'Home':
          handled();
          this.command('start');
          break;
        case 'End':
          handled();
          this.command('end');
          break;
        case 'Delete':
        case 'Backspace':
          handled();
          this.command('delete');
          break;
        case 'Escape':
          this.editor.selectNone();
          break;
        case '+':
        case '=':
          this.zoomBy(1.25);
          break;
        case '-':
        case '_':
          this.zoomBy(0.8);
          break;
        default:
          if (key === 'q') this.command('sustainDown');
          else if (key === 'e') this.command('sustainUp');
          else if (key === 'f') this.command('flip');
          else if (key === 'm') this.command('mirror');
          else if (/^[1-8]$/.test(event.key)) {
            handled();
            this.liveNote(Number(event.key) - 1);
          }
      }
    });
  }

  bindFiles() {
    const input = document.getElementById('file-input');
    input.addEventListener('change', () => {
      const files = [...input.files];
      input.value = '';
      if (this.pendingAudioTrack) {
        const track = this.pendingAudioTrack;
        this.pendingAudioTrack = null;
        if (files[0]) this.loadAudioFile(track, files[0]);
        return;
      }
      if (files.length) this.openFiles(files);
    });
    const stage = document.getElementById('stage');
    let depth = 0;
    window.addEventListener('dragenter', (event) => {
      if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
      depth++;
      stage.classList.add('dragging');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) stage.classList.remove('dragging');
    });
    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('drop', (event) => {
      event.preventDefault();
      depth = 0;
      stage.classList.remove('dragging');
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length) {
        closeDialog();
        this.openFiles(files);
      }
    });
    window.addEventListener('beforeunload', (event) => {
      if (this.editor.dirty) {
        this.saveBackup();
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  command(name) {
    const editor = this.editor;
    switch (name) {
      case 'undo':
        if (!editor.undo()) toast('Nothing to undo.');
        break;
      case 'redo':
        if (!editor.redo()) toast('Nothing to redo.');
        break;
      case 'copy':
        if (editor.copy()) toast(`Copied ${editor.selection.size}.`);
        break;
      case 'cut':
        if (editor.cut()) toast('Cut.');
        break;
      case 'paste':
        if (editor.paste(editor.snapStep(this.grid.scrollStep, 'round'))) this.sound('place', 0.5);
        else toast('Nothing to paste.');
        break;
      case 'delete':
        if (editor.removeItems(editor.selection)) this.sound('erase', 0.5);
        break;
      case 'flip':
        if (!editor.flipSelection()) toast('Select some notes first.');
        break;
      case 'mirror':
        if (!editor.mirrorSelection()) toast('Select some notes first.');
        break;
      case 'sustainUp':
        if (editor.changeSustains(editor.snapSteps)) this.sound('stretch', 0.5);
        break;
      case 'sustainDown':
        if (editor.changeSustains(-editor.snapSteps)) this.sound('stretch2', 0.5);
        break;
      case 'play':
        this.togglePlay();
        break;
      case 'start':
        this.scrollTo(0);
        break;
      case 'end':
        this.scrollTo(this.editor.msToStep(this.songLength()));
        break;
      case 'backMeasure':
        this.scrollTo(this.measureStart(this.grid.scrollStep - 0.01, -1));
        break;
      case 'forwardMeasure':
        this.scrollTo(this.measureStart(this.grid.scrollStep + 0.01, 1));
        break;
      default:
        break;
    }
  }

  measureSteps() {
    const change = this.editor.conductor.changeAtStep(this.grid.scrollStep);
    return this.editor.conductor.stepsPerMeasure(change);
  }

  measureStart(step, direction) {
    const measures = this.editor.conductor.measures(this.grid.endStep + 64).map((measure) => measure.step);
    if (direction < 0) {
      const before = measures.filter((value) => value < step - 0.001);
      return before.length ? before.at(-1) : 0;
    }
    return measures.find((value) => value > step + 0.001) ?? step;
  }

  stepBy(steps) {
    const target = this.editor.snapStep(this.grid.scrollStep + steps, 'round');
    this.scrollTo(target);
  }

  scrollTo(step) {
    this.grid.setScroll(step);
    const ms = this.editor.stepToMs(this.grid.scrollStep);
    if (this.audio.playing) this.audio.seek(ms);
    else this.audio.position = ms;
    this.scheduledUntil = ms;
    this.updatePlaybar(true);
  }

  seekToMs(ms) {
    this.scrollTo(this.editor.msToStep(ms));
  }

  playheadMs() {
    return this.editor.stepToMs(this.grid.scrollStep);
  }

  togglePlay() {
    this.audio.ensure();
    if (!this.audio.loadingSounds) this.audio.loadingSounds = this.audio.loadSounds();
    if (this.audio.playing) {
      this.audio.pause();
      this.grid.setScroll(this.editor.snapStep(this.grid.scrollStep, 'round'));
      this.audio.position = this.playheadMs();
    } else {
      if (!this.audio.length) toast('No audio loaded. The playhead still moves at the song BPM.');
      this.audio.play(this.playheadMs());
    }
  }

  setSnap(index) {
    this.editor.setSnap(index);
    document.getElementById('snap').value = String(this.editor.snapIndex);
    toast(`Snap 1/${this.editor.snap}`, 900);
    this.sound('snap', 0.4);
  }

  setSpeed(speed) {
    this.audio.setRate(speed);
    document.getElementById('speed').value = String(speed);
  }

  setZoom(value) {
    this.grid.setZoom(value);
    document.getElementById('zoom').value = String(this.grid.zoom);
  }

  zoomBy(factor) {
    this.setZoom(this.grid.zoom * factor);
  }

  liveNote(column) {
    const editor = this.editor;
    const step = editor.snapStep(this.audio.playing ? editor.msToStep(this.audio.time) : this.grid.scrollStep, 'round');
    const existing = editor.noteAt(editor.stepToMs(step), column, 2);
    if (existing) {
      editor.removeItems([existing], 'Delete');
      this.sound('erase', 0.5);
    } else {
      editor.addNote(step, column);
      this.sound('place', 0.5);
    }
  }

  songLength() {
    const notesEnd = Math.max(0, ...this.editor.notes.map((note) => note.t + (note.l || 0)), ...this.editor.events.map((event) => event.t));
    return Math.max(this.audio.length, notesEnd + 2000, 10000);
  }

  frame(now) {
    const audio = this.audio;
    if (audio.playing) {
      let time = audio.time;
      const length = this.songLength();
      if (time >= length) {
        audio.pause();
        audio.position = length;
        time = length;
      }
      this.grid.setScroll(this.editor.msToStep(time));
      this.scheduleSounds(time);
      this.grid.dirty = true;
    }
    if (this.playtest.active) this.playtest.frame(now);
    else if (this.grid.dirty) this.grid.draw();
    if (now - this.lastUi > 80) {
      this.lastUi = now;
      this.updatePlaybar();
    }
    requestAnimationFrame((time) => this.frame(time));
  }

  scheduleSounds(time) {
    const audio = this.audio;
    const lookahead = 120 * audio.rate;
    const until = time + lookahead;
    const from = this.scheduledUntil;
    if (until <= from) return;
    if (until - from > 2000) {
      this.scheduledUntil = until;
      return;
    }
    const settings = this.settings;
    if (settings.hitsoundPlayer || settings.hitsoundOpponent) {
      for (const note of this.editor.notes) {
        if (note.t <= from) continue;
        if (note.t > until) break;
        const player = note.d % 8 < 4;
        if (player ? !settings.hitsoundPlayer : !settings.hitsoundOpponent) continue;
        audio.sound(player ? 'hitPlayer' : 'hitOpponent', 0.8, audio.contextTimeFor(note.t));
      }
    }
    if (settings.metronome) {
      const conductor = this.editor.conductor;
      const firstBeat = Math.ceil(conductor.msToSteps(from) / 4 - 1e-6);
      const lastBeat = Math.floor(conductor.msToSteps(until) / 4 + 1e-6);
      for (let beat = firstBeat; beat <= lastBeat; beat++) {
        const ms = conductor.stepsToMs(beat * 4);
        if (ms <= from || ms > until) continue;
        const change = conductor.changeAtStep(beat * 4);
        const local = Math.round(beat - change.step / 4);
        audio.sound(local % change.n === 0 ? 'metronome1' : 'metronome2', 0.7, audio.contextTimeFor(ms));
      }
    }
    this.scheduledUntil = until;
  }

  updatePlaybar(force = false) {
    const ms = this.audio.playing ? this.audio.time : this.playheadMs();
    const length = this.songLength();
    const step = this.editor.msToStep(ms);
    const conductor = this.editor.conductor;
    let measure = 1;
    let measureStart = 0;
    for (const entry of conductor.measures(step + 0.001)) {
      if (entry.step > step + 0.0001) break;
      measureStart = entry.step;
      measure++;
    }
    measure = Math.max(1, measure - 1);
    const inMeasure = step - measureStart;
    document.getElementById('time').textContent = formatTime(ms);
    document.getElementById('length').textContent = formatTime(length);
    document.getElementById('position').textContent = `Measure ${measure} · Beat ${Math.floor(inMeasure / 4) + 1} · Step ${Math.floor(inMeasure % 4) + 1} · ${Math.round(conductor.bpmAt(ms) * 100) / 100} BPM`;
    const seek = document.getElementById('seek');
    if (force || document.activeElement !== seek) seek.value = String(Math.round((ms / length) * 1000));
  }

  updateTitle() {
    const meta = this.editor.song.metadata;
    const variation = this.editor.song.variation !== 'default' ? ` (${this.editor.song.variation})` : '';
    document.getElementById('song-title').textContent = `${meta.songName}${variation}`;
    document.getElementById('dirty').hidden = !this.editor.dirty;
    document.title = `${this.editor.dirty ? '• ' : ''}${meta.songName} · Chart Editor`;
  }

  updateDifficultyList() {
    const select = document.getElementById('difficulty');
    const difficulties = this.editor.song.metadata.playData.difficulties;
    if (select.dataset.list !== difficulties.join(',')) {
      select.replaceChildren(...difficulties.map((id) => el('option', { value: id, text: id })));
      select.dataset.list = difficulties.join(',');
    }
    select.value = this.editor.difficulty;
  }

  setCharacter(slot, id) {
    this.editor.metadataChanged('Character', (meta) => {
      const characters = meta.playData.characters;
      characters[slot] = id;
      if (slot === 'player') characters.playerVocals = [id];
      if (slot === 'opponent') characters.opponentVocals = [id];
    });
  }

  setSongId(value) {
    const id = slug(value);
    if (id === this.editor.song.id) return;
    this.editor.edit('Song ID', () => (this.editor.song.id = id));
  }

  setVariation(value) {
    const id = slug(value || 'default');
    if (id === this.editor.song.variation) return;
    this.editor.edit('Variation', () => (this.editor.song.variation = id));
  }

  applyOffsets() {
    const meta = this.editor.song.metadata;
    const characters = meta.playData.characters;
    this.audio.setOffset('instrumental', meta.offsets.instrumental ?? 0);
    const vocals = meta.offsets.vocals ?? {};
    this.audio.setOffset('player', (meta.offsets.instrumental ?? 0) + (vocals[characters.playerVocals?.[0] ?? characters.player] ?? 0));
    this.audio.setOffset('opponent', (meta.offsets.instrumental ?? 0) + (vocals[characters.opponentVocals?.[0] ?? characters.opponent] ?? 0));
    this.grid.dirty = true;
  }

  characterDialog(side) {
    const slot = side === 'player' ? 'player' : 'opponent';
    const current = this.editor.song.metadata.playData.characters[slot];
    const list = el(
      'div',
      { class: 'list', style: 'max-height:420px' },
      (this.library.characters ?? []).map((entry) =>
        el(
          'button',
          {
            type: 'button',
            class: `song-row${entry.id === current ? ' active' : ''}`,
            onclick: () => {
              this.setCharacter(slot, entry.id);
              closeDialog();
            }
          },
          entry.icon ? el('img', { src: asset(entry.icon), alt: '' }) : el('span', { style: 'width:30px' }),
          el('span', { class: 'title', text: entry.id }),
          el('span', { class: 'meta', text: entry.name })
        )
      )
    );
    openDialog(slot === 'player' ? 'Player Character' : 'Opponent Character', list, [], { icon: 'SetCharacter', width: '460px' });
  }

  showWelcome() {
    const backup = readJson(AUTOSAVE_KEY);
    const search = el('input', { type: 'text', placeholder: 'Search songs…', style: 'width:100%;margin-bottom:6px' });
    const list = el('div', { class: 'list songs' });
    const renderSongs = () => {
      const query = search.value.trim().toLowerCase();
      list.replaceChildren(
        ...this.library.songs
          .filter((song) => !query || song.name.toLowerCase().includes(query) || song.id.includes(query) || song.artist.toLowerCase().includes(query))
          .map((song) => {
            const row = el('div', { style: 'border-bottom:1px solid #eee;padding:4px 8px' });
            row.append(
              el('div', { class: 'row', style: 'justify-content:space-between' }, el('strong', { text: song.name }), el('span', { class: 'meta', text: song.artist })),
              el(
                'div',
                { class: 'variation-picker' },
                song.variations.map((variation) =>
                  el('button', {
                    type: 'button',
                    text: variation === 'default' ? 'Default' : variation[0].toUpperCase() + variation.slice(1),
                    onclick: () => {
                      closeDialog();
                      this.openLibrarySong(song.id, variation);
                    }
                  })
                )
              )
            );
            return row;
          })
      );
    };
    search.addEventListener('input', renderSongs);
    renderSongs();
    const actions = el(
      'div',
      { class: 'actions' },
      el('button', { type: 'button', class: 'primary', onclick: () => this.newChartDialog() }, 'Create New Chart', el('small', { text: 'Start from an empty grid and add your own audio.' })),
      el('button', { type: 'button', onclick: () => (closeDialog(), this.pickFiles()) }, 'Open Files', el('small', { text: '.fnfc, V-Slice chart and metadata, Psych Engine or legacy JSON, and audio.' })),
      backup
        ? el('button', { type: 'button', onclick: () => this.restoreBackup() }, 'Restore Backup', el('small', { text: `${backup.song?.metadata?.songName ?? 'Song'} · saved ${new Date(backup.saved).toLocaleString()}` }))
        : null,
      el('div', { class: 'dropzone', text: 'Or drop files anywhere on the editor.' }),
      el('button', { type: 'button', onclick: () => this.showGuide() }, 'Controls', el('small', { text: 'Every key and mouse action.' }))
    );
    openDialog('Welcome to the Chart Editor', el('div', { class: 'welcome' }, actions, el('div', {}, el('h3', { text: 'Song Library', style: 'margin-top:0' }), search, list)), [], { icon: 'FocusCamera' });
    this.sound('open', 0.4);
  }

  newChartDialog() {
    const name = el('input', { type: 'text', value: 'New Song' });
    const artist = el('input', { type: 'text', value: '' });
    const bpm = el('input', { type: 'number', value: '120', min: 1, step: 'any' });
    const difficulties = el('input', { type: 'text', value: 'easy, normal, hard' });
    const characterOptions = (selected) => {
      const select = el('select', {}, (this.library.characters ?? []).map((entry) => el('option', { value: entry.id, text: entry.id })));
      select.value = selected;
      return select;
    };
    const player = characterOptions('bf');
    const opponent = characterOptions('dad');
    const girlfriend = characterOptions('gf');
    const audioInput = el('input', { type: 'file', accept: 'audio/*,.ogg', multiple: true });
    const body = el(
      'div',
      { class: 'form' },
      el('label', { text: 'Song Name' }),
      name,
      el('label', { text: 'Artist' }),
      artist,
      el('label', { text: 'BPM' }),
      bpm,
      el('label', { text: 'Difficulties' }),
      difficulties,
      el('label', { text: 'Player' }),
      player,
      el('label', { text: 'Opponent' }),
      opponent,
      el('label', { text: 'Girlfriend' }),
      girlfriend,
      el('label', { text: 'Audio' }),
      audioInput,
      el('p', { class: 'hint wide', text: 'Pick the instrumental and vocals at once. Files named Inst and Voices-<character> are sorted on their own.' })
    );
    const create = async () => {
      const song = newSong(name.value.trim() || 'New Song');
      const meta = song.metadata;
      meta.artist = artist.value.trim() || 'Unknown';
      meta.timeChanges[0].bpm = Number(bpm.value) > 0 ? Number(bpm.value) : 120;
      const list = difficulties.value.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
      meta.playData.difficulties = list.length ? [...new Set(list)] : ['normal'];
      meta.playData.ratings = Object.fromEntries(meta.playData.difficulties.map((id) => [id, 1]));
      Object.assign(meta.playData.characters, { player: player.value, opponent: opponent.value, girlfriend: girlfriend.value, playerVocals: [player.value], opponentVocals: [opponent.value] });
      song.chart = normalizeChart({}, meta.playData.difficulties);
      closeDialog();
      if (this.editor.dirty && !(await confirmDialog('New Chart', 'Discard the changes to the current chart?', 'Discard'))) return;
      this.audio.clearTracks();
      this.editor.load(song, null);
      this.applyOffsets();
      const files = [...audioInput.files];
      if (files.length) await this.openFiles(files);
      toast('New chart ready.');
    };
    openDialog('New Chart', body, [el('button', { type: 'button', text: 'Cancel', onclick: () => closeDialog() }), el('button', { type: 'button', class: 'primary', text: 'Create', onclick: create })], { icon: 'BPMChange', width: '520px' });
  }

  showGuide() {
    const rows = (list) => el('table', {}, list.map(([keys, what]) => el('tr', {}, el('td', { text: keys }), el('td', { text: what }))));
    openDialog(
      'Controls',
      el(
        'div',
        { class: 'guide' },
        el('h3', { text: 'Mouse' }),
        rows([
          ['Click', 'Place a note or event, or select one'],
          ['Click + drag down', 'Place a hold note'],
          ['Drag a hold end', 'Change its length'],
          ['Drag a note', 'Move the selection in time and lanes'],
          ['Right click', 'Delete'],
          ['Shift + drag / Right drag', 'Box select'],
          ['Shift / Ctrl + click', 'Add to the selection'],
          ['Double click', 'Edit a note or event in the toolbox'],
          ['Wheel', 'Scroll (Shift is faster, Ctrl zooms)'],
          ['Character icons', 'Change the player or opponent'],
          ['Song overview', 'Click or drag to jump']
        ]),
        el('h3', { text: 'Keyboard' }),
        rows([
          ['Space', 'Play / pause'],
          ['W S / ↑ ↓', 'Move by the snap (Shift: a measure)'],
          ['← →', 'Change the snap'],
          ['Page Up / Down', 'Previous / next measure'],
          ['Home / End', 'Start / end of the song'],
          ['1 – 8', 'Place or remove a note at the playhead, even while playing'],
          ['Q / E', 'Shorter / longer holds'],
          ['F / M', 'Flip sides / mirror lanes'],
          ['Ctrl+Z / Ctrl+Y', 'Undo / redo'],
          ['Ctrl+C / X / V', 'Copy / cut / paste at the playhead'],
          ['Ctrl+A / Ctrl+D', 'Select all / none'],
          ['Delete', 'Delete the selection'],
          ['Ctrl+S', 'Save as .fnfc'],
          ['Enter', 'Playtest from the playhead (Shift: from the start)'],
          ['+ / -', 'Zoom']
        ]),
        el('h3', { text: 'Playtest' }),
        rows([
          ['D F J K / ← ↓ ↑ →', 'Hit notes'],
          ['Esc', 'Back to the editor'],
          ['Enter', 'Pause'],
          ['B', 'Botplay']
        ]),
        el('p', { class: 'hint', text: 'Lanes 1-4 are the opponent and 5-8 the player, like in the game. Charts are saved in the V-Slice format, and you can also export Psych Engine charts.' })
      ),
      [],
      { icon: 'ScrollSpeed' }
    );
  }

  openTapTempo() {
    const taps = [];
    const label = el('strong', { text: 'Tap' , style: 'font-size:28px;display:block;text-align:center;margin:12px 0' });
    const tap = () => {
      const now = performance.now();
      if (taps.length && now - taps.at(-1) > 2000) taps.length = 0;
      taps.push(now);
      if (taps.length > 16) taps.shift();
      if (taps.length >= 2) {
        const average = (taps.at(-1) - taps[0]) / (taps.length - 1);
        label.textContent = `${Math.round((60000 / average) * 100) / 100} BPM`;
      }
      this.sound('key1', 0.5);
    };
    const button = el('button', { type: 'button', class: 'primary', text: 'Tap here or press T', style: 'width:100%;padding:18px', onclick: tap });
    const key = (event) => {
      if (event.key.toLowerCase() === 't') tap();
    };
    window.addEventListener('keydown', key);
    openDialog('Tap BPM', el('div', {}, label, button), [
      el('button', {
        type: 'button',
        text: 'Use for the song',
        onclick: () => {
          const bpm = parseFloat(label.textContent);
          if (bpm > 0) this.editor.metadataChanged('BPM', (meta) => (meta.timeChanges[0].bpm = bpm));
          closeDialog();
        }
      })
    ], { icon: 'BPMChange', width: '380px', onClose: () => window.removeEventListener('keydown', key) });
  }

  pickFiles() {
    this.pendingAudioTrack = null;
    const input = document.getElementById('file-input');
    input.multiple = true;
    input.click();
  }

  pickAudio(track) {
    this.pendingAudioTrack = track;
    const input = document.getElementById('file-input');
    input.multiple = false;
    input.click();
  }

  async loadAudioFile(track, file) {
    try {
      const data = await file.arrayBuffer();
      await this.audio.setTrack(track, data, file.name);
      this.applyOffsets();
      toast(`Loaded ${file.name}`);
    } catch {
      toast(`Couldn't decode ${file.name}.`);
    }
  }

  removeAudio(track) {
    this.audio.setTrack(track, null);
  }

  async openFiles(files) {
    const jsons = [];
    const audios = [];
    for (const file of files) {
      const name = file.name.toLowerCase();
      if (name.endsWith('.fnfc') || name.endsWith('.zip')) {
        await this.openFnfc(file);
        return;
      }
      if (name.endsWith('.json')) jsons.push(file);
      else if (/\.(ogg|mp3|wav|m4a|flac|opus|webm)$/.test(name) || file.type.startsWith('audio/')) audios.push(file);
    }
    if (jsons.length) {
      let metadata = null;
      let chart = null;
      let legacy = null;
      for (const file of jsons) {
        try {
          const result = readChartFile(await file.text(), file.name);
          if (result.type === 'metadata') metadata = { data: result.metadata, name: file.name };
          else if (result.type === 'chart') chart = { data: result.chart, name: file.name };
          else legacy = { ...result, name: file.name };
        } catch (error) {
          toast(`${file.name}: ${error.message}`, 4000);
        }
      }
      if (this.editor.dirty && (metadata || chart || legacy) && !(await confirmDialog('Open Chart', 'Discard the changes to the current chart?', 'Discard'))) return;
      if (legacy) {
        const id = slug(legacy.metadata.songName);
        this.audio.clearTracks();
        this.editor.load({ id, variation: 'default', metadata: legacy.metadata, chart: legacy.chart }, null);
        this.editor.setDifficulty(legacy.difficulty);
        toast(`Imported ${legacy.name}`);
      } else if (metadata || chart) {
        const meta = metadata ? metadata.data : normalizeMetadata(this.editor.song.metadata);
        const match = (metadata?.name ?? chart?.name ?? '').match(/^(.*?)-(?:metadata|chart)(?:-([^.]+))?\.json$/i);
        const id = match ? match[1] : this.editor.song.id;
        const variation = match?.[2] ?? 'default';
        const chartData = chart ? chart.data : {};
        if (!metadata && chart) {
          for (const difficulty of Object.keys(chart.data.notes ?? {})) if (!meta.playData.difficulties.includes(difficulty)) meta.playData.difficulties.push(difficulty);
        }
        this.audio.clearTracks();
        this.editor.load({ id, variation, metadata: meta, chart: normalizeChart(chartData, meta.playData.difficulties) }, null);
        toast(chart && metadata ? `Opened ${meta.songName}` : chart ? 'Opened the chart. Load its metadata too for the right BPM and characters.' : 'Opened the metadata. The chart is empty.', 3500);
      }
      this.applyOffsets();
    }
    if (audios.length) await this.assignAudio(audios);
  }

  async assignAudio(files) {
    const characters = this.editor.song.metadata.playData.characters;
    const plan = audioPlan(this.editor.song, files.map((file) => file.name));
    const used = new Set();
    const assign = async (track, file) => {
      if (!file || used.has(file)) return;
      used.add(file);
      await this.loadAudioFile(track, file);
    };
    const byName = (name) => files.find((file) => file.name === name);
    await assign('instrumental', byName(plan.instrumental) ?? files.find((file) => /^inst/i.test(file.name)));
    await assign('player', byName(plan.player) ?? files.find((file) => !used.has(file) && new RegExp(`voices-${escapeRegex(characters.player.split('-')[0])}`, 'i').test(file.name)));
    await assign('opponent', byName(plan.opponent) ?? files.find((file) => !used.has(file) && new RegExp(`voices-${escapeRegex(characters.opponent.split('-')[0])}`, 'i').test(file.name)));
    for (const file of files) {
      if (used.has(file)) continue;
      const track = !this.audio.tracks.instrumental.buffer ? 'instrumental' : !this.audio.tracks.player.buffer ? 'player' : !this.audio.tracks.opponent.buffer ? 'opponent' : null;
      if (!track) break;
      await assign(track, file);
    }
  }

  async openFnfc(file) {
    try {
      const { song, audio } = await readFnfc(file);
      if (this.editor.dirty && !(await confirmDialog('Open Chart', 'Discard the changes to the current chart?', 'Discard'))) return;
      this.audio.clearTracks();
      this.editor.load(song, null);
      const plan = audioPlan(song, Object.keys(audio));
      const tasks = [];
      for (const [track, name] of Object.entries(plan)) if (name && audio[name]) tasks.push(this.audio.setTrack(track, audio[name], name).catch(() => toast(`Couldn't decode ${name}.`)));
      await Promise.all(tasks);
      this.applyOffsets();
      toast(`Opened ${song.metadata.songName}`);
    } catch (error) {
      toast(`Couldn't open ${file.name}: ${error.message}`, 4000);
    }
  }

  async openLibrarySong(id, variation = 'default', keepChart = null) {
    const entry = this.library.songs.find((song) => song.id === id);
    if (!entry) return;
    if (!keepChart && this.editor.dirty && !(await confirmDialog('Open Song', 'Discard the changes to the current chart?', 'Discard'))) return;
    const suffix = variation === 'default' ? '' : `-${variation}`;
    toast(`Loading ${entry.name}…`, 10000);
    try {
      let song = keepChart;
      if (!song) {
        const [metadata, chart] = await Promise.all([loadJson(`gameplay/songs/${id}/${id}-metadata${suffix}.json`), loadJson(`gameplay/songs/${id}/${id}-chart${suffix}.json`)]);
        song = { id, variation, metadata, chart };
      }
      this.audio.clearTracks();
      this.editor.load(song, { library: id, variation });
      this.applyOffsets();
      const plan = audioPlan(this.editor.song, entry.audio);
      await Promise.all(
        Object.entries(plan).map(async ([track, name]) => {
          if (!name) return;
          try {
            const data = await loadBuffer(`gameplay/songs/${id}/${name}`);
            await this.audio.setTrack(track, data, name);
          } catch {
            toast(`Couldn't load ${name}.`);
          }
        })
      );
      this.applyOffsets();
      toast(`${this.editor.song.metadata.songName} is ready.`);
      history.replaceState(null, '', `?song=${encodeURIComponent(id)}${variation !== 'default' ? `&variation=${encodeURIComponent(variation)}` : ''}`);
    } catch (error) {
      toast(`Couldn't load ${entry.name}: ${error.message}`, 4000);
    }
  }

  audioFiles() {
    const plan = audioPlan(this.editor.song, null);
    const files = {};
    for (const track of ['instrumental', 'player', 'opponent']) {
      const info = this.audio.tracks[track];
      if (!info.data) continue;
      const extension = (info.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '.ogg').toLowerCase();
      const base = (plan[track] ?? (track === 'instrumental' ? 'Inst.ogg' : `Voices-${track}.ogg`)).replace(/\.ogg$/, '');
      files[`${base}${extension}`] = info.data;
    }
    return files;
  }

  async saveFnfc() {
    try {
      toast('Packing…', 10000);
      const blob = await buildFnfc(this.editor.song, this.audioFiles());
      const suffix = this.editor.song.variation !== 'default' ? `-${this.editor.song.variation}` : '';
      download(blob, `${this.editor.song.id}${suffix}.fnfc`);
      this.editor.dirty = false;
      this.updateTitle();
      this.saveBackup();
      toast('Saved .fnfc');
    } catch (error) {
      toast(`Couldn't save: ${error.message}`, 4000);
    }
  }

  exportJson(kind) {
    const names = fileNames(this.editor.song);
    const text = kind === 'chart' ? exportChart(this.editor.song) : exportMetadata(this.editor.song);
    download(new Blob([text], { type: 'application/json' }), kind === 'chart' ? names.chart : names.metadata);
    toast(`Exported ${kind === 'chart' ? names.chart : names.metadata}`);
  }

  exportPsychJson() {
    const text = exportPsych(this.editor.song, this.editor.difficulty);
    const name = `${this.editor.song.id}${this.editor.difficulty === 'normal' ? '' : `-${this.editor.difficulty}`}.json`;
    download(new Blob([text], { type: 'application/json' }), name);
    toast(`Exported ${name} for Psych Engine`);
  }

  queueAutosave() {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => this.saveBackup(), 1500);
  }

  saveBackup() {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ saved: Date.now(), song: this.editor.song, source: this.editor.source, difficulty: this.editor.difficulty }));
    } catch {}
  }

  async restoreBackup() {
    const backup = readJson(AUTOSAVE_KEY);
    if (!backup?.song) return toast('No backup.');
    closeDialog();
    if (backup.source?.library) {
      await this.openLibrarySong(backup.source.library, backup.source.variation, backup.song);
    } else {
      this.audio.clearTracks();
      this.editor.load(backup.song, backup.source);
      toast('Backup restored. Load the audio again from the Audio tab.', 4000);
    }
    if (backup.difficulty) this.editor.setDifficulty(backup.difficulty);
    this.editor.dirty = true;
    this.updateTitle();
  }

  async fnfPayload() {
    const song = this.editor.song;
    const suffix = song.variation !== 'default' ? `-${song.variation}` : '';
    const name = `${song.id}${suffix}.fnfc`;
    const blob = await buildFnfc(song, this.audioFiles());
    return { song: song.metadata?.songName ?? song.id, files: [{ name, blob }] };
  }

  async playInFnf() {
    try {
      if (this.audio.playing) this.audio.pause();
      if (this.fnfOpener) {
        toast('Sending chart…', 5000);
        sendToOpener(this.fnfOpener, await this.fnfPayload());
        toast('Chart sent to Test Song');
        setTimeout(() => window.close(), 600);
        return;
      }
      toast('Opening Test Song…', 4000);
      await playInFnf(() => this.fnfPayload());
      toast('Chart sent to Test Song');
    } catch (error) {
      toast(error.message, 5000);
    }
  }

  startPlaytest(fromStart) {
    if (this.audio.playing) this.audio.pause();
    this.playtest.start(fromStart ? 0 : this.playheadMs());
  }

  endPlaytest(ms) {
    this.seekToMs(ms);
    this.grid.resize();
  }
}

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function boot() {
  let library = { songs: [], characters: [], icons: {}, stages: [], noteStyles: ['funkin', 'pixel'] };
  try {
    const response = await fetch('data/library.json');
    if (response.ok) library = await response.json();
  } catch {}
  const app = new App(library);
  window.chartEditor = app;
  app.fnfOpener = pickerOpener();
  if (app.fnfOpener) {
    announcePicker(app.fnfOpener);
    setTimeout(() => toast('Open or build your chart, then use Test > Play in Test Song', 6000), 800);
  }
  Promise.all([document.fonts?.load('700 14px Inconsolata'), document.fonts?.load('14px "VCR OSD Mono"')]).then(() => (app.grid.dirty = true)).catch(() => {});
  app.start();
}

boot();

