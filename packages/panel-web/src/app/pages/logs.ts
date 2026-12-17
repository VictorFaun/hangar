import { Component, ElementRef, computed, effect, input, signal, viewChild, type OnDestroy } from '@angular/core';

const MAX_LINES = 2000;

/** Logs en vivo por Server-Sent Events, con filtro de texto y pausa. */
@Component({
  selector: 'hangar-logs',
  template: `
    <div class="bar">
      <div class="segmented">
        @for (f of filters; track f.id) {
          <button [class.active]="source() === f.id" (click)="source.set(f.id)">{{ f.label }}</button>
        }
      </div>
      <input class="search" placeholder="Filtrar líneas…" [value]="query()" (input)="query.set($any($event.target).value)" />
      <span class="live" [class.on]="state() === 'live'">{{ stateText[state()] }}</span>
      <span class="spacer"></span>
      <button (click)="paused.set(!paused())">{{ paused() ? 'Seguir' : 'Pausar' }}</button>
      <button (click)="lines.set([])">Limpiar</button>
    </div>
    <div class="term" #term>
      @for (l of visible(); track $index) {
        <div class="ln" [class.err]="isError(l)">{{ l }}</div>
      } @empty {
        <div class="ln faint">{{ state() === 'error' ? error() : 'Esperando líneas…' }}</div>
      }
    </div>
    <p class="faint foot">Se muestran las últimas {{ maxLines }} líneas. {{ hidden() ? hidden() + ' líneas ocultas por el filtro.' : '' }}</p>
  `,
  styles: `
    .bar { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
    .search { width: 260px; }
    .spacer { flex: 1; }
    .live { font-size: 12px; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; }
    .live::before { content: ''; width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid var(--idle-dot); box-sizing: border-box; }
    .live.on { color: var(--ok); }
    .live.on::before { background: var(--ok-dot); border-color: var(--ok-dot); }
    .term { background: var(--term-bg); color: var(--term-text); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; height: 520px; overflow: auto; font: 12.5px/1.6 var(--mono); }
    .ln { white-space: pre-wrap; word-break: break-all; }
    .ln { padding: 0 2px; border-radius: 3px; }
    .ln:hover { background: rgba(255, 255, 255, 0.04); }
    .ln.err { color: #ff8a80; }
    .ts { color: #8a94a3; }
    .foot { font-size: 12px; margin: 8px 0 0; }
    @media (max-width: 760px) {
      .bar { flex-wrap: wrap; gap: 8px; }
      .bar .segmented { flex: 1 1 100%; }
      .bar .segmented button { flex: 1; justify-content: center; }
      .bar > button { min-height: 36px; padding: 6px 14px; }
      .search { width: 100%; order: 3; }
      .term { height: calc(100dvh - 300px); min-height: 320px; padding: 10px; font-size: 11.5px; border-radius: 12px; }
    }
  `,
})
export class LogsView implements OnDestroy {
  /** Ruta del entorno, como "clinica/qa/api". */
  readonly path = input.required<string>();
  protected readonly filters = [
    { id: 'all', label: 'Todo' },
    { id: 'app', label: 'App' },
    { id: 'nginx', label: 'Nginx' },
  ] as const;
  protected readonly stateText = { connecting: 'conectando…', live: 'en vivo', ended: 'terminado', error: 'sin conexión' } as const;
  protected readonly maxLines = MAX_LINES;
  protected readonly source = signal<'all' | 'app' | 'nginx'>('all');
  protected readonly query = signal('');
  protected readonly paused = signal(false);
  protected readonly lines = signal<string[]>([]);
  protected readonly state = signal<'connecting' | 'live' | 'ended' | 'error'>('connecting');
  protected readonly error = signal('');
  private readonly term = viewChild<ElementRef<HTMLDivElement>>('term');
  private es?: EventSource;
  private buffer: string[] = [];

  protected readonly visible = computed(() => {
    const q = this.query().toLowerCase();
    return q ? this.lines().filter((l) => l.toLowerCase().includes(q)) : this.lines();
  });
  protected readonly hidden = computed(() => this.lines().length - this.visible().length);

  constructor() {
    effect((onCleanup) => {
      const src = this.source();
      const url = `/api/apps/${this.path()}/logs?lines=200${src === 'all' ? '' : `&filter=${src}`}`;
      this.lines.set([]);
      this.state.set('connecting');
      const es = new EventSource(url);
      this.es = es;
      es.addEventListener('open', () => this.state.set('live'));
      es.addEventListener('line', (ev) => this.push(JSON.parse((ev as MessageEvent<string>).data) as string));
      es.addEventListener('end', () => {
        this.state.set('ended');
        es.close();
      });
      es.addEventListener('failure', (ev) => {
        this.error.set(JSON.parse((ev as MessageEvent<string>).data) as string);
        this.state.set('error');
        es.close();
      });
      es.addEventListener('error', () => {
        if (es.readyState === EventSource.CLOSED) {
          this.error.set('se perdió la conexión con el panel');
          this.state.set('error');
        }
      });
      onCleanup(() => es.close());
    });
    effect(() => {
      if (!this.paused() && this.buffer.length) {
        const add = this.buffer;
        this.buffer = [];
        this.append(add);
      }
    });
  }

  ngOnDestroy(): void {
    this.es?.close();
  }

  protected isError(l: string): boolean {
    return /\b(error|fatal|5\d\d)\b/i.test(l);
  }

  private push(line: string): void {
    if (this.paused()) {
      this.buffer.push(line);
      return;
    }
    this.append([line]);
  }

  private append(add: string[]): void {
    const el = this.term()?.nativeElement;
    const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    this.lines.update((l) => [...l, ...add].slice(-MAX_LINES));
    if (atBottom) requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight));
  }
}
