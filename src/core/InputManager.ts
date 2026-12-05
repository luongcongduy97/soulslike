export type InputAction = 'forward' | 'backward' | 'left' | 'right' | 'sprint' | 'jump';

export interface MoveAxis {
  x: number;
  y: number;
}

const BINDINGS: Record<InputAction, readonly string[]> = {
  forward: ['KeyW', 'ArrowUp'],
  backward: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
};

export class InputManager {
  private readonly held = new Set<string>();
  private readonly pressedAt = new Map<InputAction, number>();
  private readonly actionByCode = new Map<string, InputAction>();

  constructor() {
    for (const [action, codes] of Object.entries(BINDINGS) as [InputAction, readonly string[]][]) {
      for (const code of codes) this.actionByCode.set(code, action);
    }
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  isDown(action: InputAction): boolean {
    return BINDINGS[action].some((code) => this.held.has(code));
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

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.onBlur();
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
  };
}