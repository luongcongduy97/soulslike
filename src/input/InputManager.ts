// src/input/InputManager.ts
export type InputAction =
  | 'forward' | 'backward' | 'left' | 'right' | 'sprint' | 'jump'
  | 'lookUp' | 'lookDown' | 'lookLeft' | 'lookRight'
  | 'lockOn' | 'targetLeft' | 'targetRight'
  | 'dodge' | 'parry' | 'lightAttack' | 'heavyAttack'
  | 'flask' | 'interact' | 'toggleControls';

export interface MoveAxis { x: number; y: number }

export interface InputManagerOptions {
  arrowKeys?: 'move' | 'look';
  pointerLockOnClick?: boolean;
}

const BASE_BINDINGS: Record<InputAction, readonly string[]> = {
  forward: ['KeyW'],
  backward: ['KeyS'],
  left: ['KeyA'],
  right: ['KeyD'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['KeyV'],
  dodge: ['Space'],
  parry: ['KeyC'],
  lookUp: ['KeyI'],
  lookDown: ['KeyK'],
  lookLeft: ['KeyJ'],
  lookRight: ['KeyL'],
  lockOn: ['KeyQ', 'Tab', 'Mouse1'],
  targetLeft: ['KeyZ'],
  targetRight: ['KeyX'],
  lightAttack: ['KeyF', 'Mouse0'],
  heavyAttack: ['KeyG', 'Mouse2'],
  flask: ['KeyR'],
  interact: ['KeyE'],
  toggleControls: ['KeyH'],
};

const ARROW_MOVE: Partial<Record<InputAction, string>> = {
  forward: 'ArrowUp', backward: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
};
const ARROW_LOOK: Partial<Record<InputAction, string>> = {
  lookUp: 'ArrowUp', lookDown: 'ArrowDown', lookLeft: 'ArrowLeft', lookRight: 'ArrowRight',
};

const CLICK_TRAVEL_PX = 4;

export class InputManager {
  private readonly domElement: HTMLElement;
  private readonly pointerLockOnClick: boolean;
  private readonly bindings: Record<InputAction, string[]>;
  private readonly codeToActions = new Map<string, InputAction[]>();
  private readonly held = new Set<string>();
  private readonly pressedAt = new Map<InputAction, number>();
  private readonly delta: MoveAxis = { x: 0, y: 0 };
  private readonly abort = new AbortController();
  private dragging = false;
  private dragTravel = 0;

  constructor(domElement: HTMLElement, options: InputManagerOptions = {}) {
    this.domElement = domElement;
    this.pointerLockOnClick = options.pointerLockOnClick ?? true;

    const actions = Object.keys(BASE_BINDINGS) as InputAction[];
    this.bindings = {} as Record<InputAction, string[]>;
    for (const action of actions) this.bindings[action] = [...BASE_BINDINGS[action]];
    const arrows = (options.arrowKeys ?? 'move') === 'move' ? ARROW_MOVE : ARROW_LOOK;
    for (const action of actions) {
      const code = arrows[action];
      if (code) this.bindings[action].push(code);
    }
    for (const action of actions) {
      for (const code of this.bindings[action]) {
        const list = this.codeToActions.get(code) ?? [];
        list.push(action);
        this.codeToActions.set(code, list);
      }
    }

    const { signal } = this.abort;
    window.addEventListener('keydown', this.onKeyDown, { signal });
    window.addEventListener('keyup', this.onKeyUp, { signal });
    window.addEventListener('blur', this.onBlur, { signal });
    window.addEventListener('mouseup', this.onMouseUp, { signal });
    window.addEventListener('mousemove', this.onMouseMove, { signal });
    domElement.addEventListener('mousedown', this.onMouseDown, { signal });
    domElement.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    document.addEventListener('pointerlockchange', this.onPointerLockChange, { signal });
  }

  get isPointerLocked(): boolean {
    return document.pointerLockElement === this.domElement;
  }

  isDown(action: InputAction): boolean {
    return this.bindings[action].some((code) => this.held.has(code));
  }

  consumePressed(action: InputAction, maxAgeMs = 150): boolean {
    const at = this.pressedAt.get(action);
    if (at === undefined) return false;
    this.pressedAt.delete(action);
    return performance.now() - at <= maxAgeMs;
  }

  moveAxis(out: MoveAxis): MoveAxis {
    out.x = (this.isDown('right') ? 1 : 0) - (this.isDown('left') ? 1 : 0);
    out.y = (this.isDown('forward') ? 1 : 0) - (this.isDown('backward') ? 1 : 0);
    const length = Math.hypot(out.x, out.y);
    if (length > 1) {
      out.x /= length;
      out.y /= length;
    }
    return out;
  }

  consumeMouseDelta(out: MoveAxis): MoveAxis {
    out.x = this.delta.x;
    out.y = this.delta.y;
    this.delta.x = 0;
    this.delta.y = 0;
    return out;
  }

  requestPointerLock(): void {
    if (this.isPointerLocked) return;
    void Promise.resolve(this.domElement.requestPointerLock()).catch(() => undefined);
  }

  exitPointerLock(): void {
    if (this.isPointerLocked) document.exitPointerLock();
  }

  dispose(): void {
    this.abort.abort();
    this.exitPointerLock();
    this.held.clear();
    this.pressedAt.clear();
  }

  private pressCode(code: string): void {
    this.held.add(code);
    const now = performance.now();
    for (const action of this.codeToActions.get(code) ?? []) this.pressedAt.set(action, now);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.codeToActions.has(e.code)) return;
    if (!e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
    if (e.repeat || this.held.has(e.code)) return;
    this.pressCode(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };

  private onBlur = (): void => {
    this.held.clear();
    this.dragging = false;
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button === 1) {
      e.preventDefault();
      this.pressCode('Mouse1');
      return;
    }
    if (this.isPointerLocked) {
      this.pressCode(`Mouse${e.button}`);
      return;
    }
    if (e.button === 0) {
      this.dragging = true;
      this.dragTravel = 0;
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    this.held.delete(`Mouse${e.button}`);
    if (e.button === 0 && this.dragging) {
      this.dragging = false;
      if (this.dragTravel < CLICK_TRAVEL_PX && this.pointerLockOnClick) this.requestPointerLock();
    }
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.isPointerLocked && !this.dragging) return;
    this.delta.x += e.movementX;
    this.delta.y += e.movementY;
    if (this.dragging) this.dragTravel += Math.hypot(e.movementX, e.movementY);
  };

  private onPointerLockChange = (): void => {
    this.dragging = false;
    for (const code of ['Mouse0', 'Mouse1', 'Mouse2']) this.held.delete(code);
  };
}