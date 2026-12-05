export type InputAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'sprint'
  | 'jump'
  | 'lookUp'
  | 'lookDown'
  | 'lookLeft'
  | 'lookRight'
  | 'lockOn'
  | 'targetLeft'
  | 'targetRight';

export interface MoveAxis {
  x: number;
  y: number;
}

export interface InputManagerOptions {
  arrowKeys?: 'move' | 'look';
  pointerLockOnClick?: boolean;
}

const MIDDLE_BUTTON = 1;
const CLICK_DRAG_THRESHOLD = 5;

function buildBindings(arrowKeys: 'move' | 'look'): Record<InputAction, readonly string[]> {
  const move = arrowKeys === 'move';
  return {
    forward: move ? ['KeyW', 'ArrowUp'] : ['KeyW'],
    backward: move ? ['KeyS', 'ArrowDown'] : ['KeyS'],
    left: move ? ['KeyA', 'ArrowLeft'] : ['KeyA'],
    right: move ? ['KeyD', 'ArrowRight'] : ['KeyD'],
    sprint: ['ShiftLeft', 'ShiftRight'],
    jump: ['Space'],
    lookUp: move ? ['KeyI'] : ['KeyI', 'ArrowUp'],
    lookDown: move ? ['KeyK'] : ['KeyK', 'ArrowDown'],
    lookLeft: move ? ['KeyJ'] : ['KeyJ', 'ArrowLeft'],
    lookRight: move ? ['KeyL'] : ['KeyL', 'ArrowRight'],
    lockOn: ['KeyQ', 'Tab'],
    targetLeft: ['KeyZ'],
    targetRight: ['KeyX'],
  };
}

export class InputManager {
  private readonly domElement: HTMLElement;
  private readonly bindings: Record<InputAction, readonly string[]>;
  private readonly pointerLockOnClick: boolean;
  private readonly held = new Set<string>();
  private readonly pressedAt = new Map<InputAction, number>();
  private readonly actionByCode = new Map<string, InputAction>();

  private dragging = false;
  private dragDistance = 0;
  private mouseDx = 0;
  private mouseDy = 0;

  constructor(domElement: HTMLElement, options: InputManagerOptions = {}) {
    this.domElement = domElement;
    this.bindings = buildBindings(options.arrowKeys ?? 'move');
    this.pointerLockOnClick = options.pointerLockOnClick ?? true;

    for (const [action, codes] of Object.entries(this.bindings) as [InputAction, readonly string[]][]) {
      for (const code of codes) this.actionByCode.set(code, action);
    }

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('mousemove', this.onMouseMove);
    domElement.addEventListener('pointerdown', this.onPointerDown);
    domElement.addEventListener('mousedown', this.onMouseDown);
    domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  get isPointerLocked(): boolean {
    return document.pointerLockElement === this.domElement;
  }

  isDown(action: InputAction): boolean {
    return this.bindings[action].some((code) => this.held.has(code));
  }

  consumePressed(action: InputAction, maxAgeMs = 150): boolean {
    const time = this.pressedAt.get(action);
    if (time === undefined) return false;
    this.pressedAt.delete(action);
    return performance.now() - time <= maxAgeMs;
  }

  moveAxis(out: MoveAxis): MoveAxis {
    out.x = Number(this.isDown('right')) - Number(this.isDown('left'));
    out.y = Number(this.isDown('forward')) - Number(this.isDown('backward'));
    return out;
  }

  consumeMouseDelta(out: MoveAxis): MoveAxis {
    out.x = this.mouseDx;
    out.y = this.mouseDy;
    this.mouseDx = this.mouseDy = 0;
    return out;
  }

  requestPointerLock(): void {
    void Promise.resolve(this.domElement.requestPointerLock()).catch(() => undefined);
  }

  exitPointerLock(): void {
    if (this.isPointerLocked) document.exitPointerLock();
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.domElement.removeEventListener('mousedown', this.onMouseDown);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
    this.onBlur();
    this.exitPointerLock();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const action = this.actionByCode.get(event.code);
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (event.repeat) return;
    this.held.add(event.code);
    this.pressedAt.set(action, performance.now());
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.held.delete(event.code);
  };

  private readonly onBlur = (): void => {
    this.held.clear();
    this.pressedAt.clear();
    this.dragging = false;
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button === MIDDLE_BUTTON) return;
    this.dragging = true;
    this.dragDistance = 0;
  };

  private readonly onMouseDown = (event: MouseEvent): void => {
    if (event.button !== MIDDLE_BUTTON) return;
    event.preventDefault();
    this.pressedAt.set('lockOn', performance.now());
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button === MIDDLE_BUTTON) return;
    if (this.dragging && this.pointerLockOnClick && !this.isPointerLocked && this.dragDistance < CLICK_DRAG_THRESHOLD) {
      this.requestPointerLock();
    }
    this.dragging = false;
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.dragging && !this.isPointerLocked) return;
    this.mouseDx += event.movementX;
    this.mouseDy += event.movementY;
    this.dragDistance += Math.abs(event.movementX) + Math.abs(event.movementY);
  };

  private readonly onContextMenu = (event: Event): void => {
    event.preventDefault();
  };
}