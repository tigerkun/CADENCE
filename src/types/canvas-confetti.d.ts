declare module 'canvas-confetti' {
  interface ConfettiOptions {
    particleCount?: number;
    angle?: number;
    spread?: number;
    startVelocity?: number;
    decay?: number;
    gravity?: number;
    origin?: { x?: number; y?: number };
    colors?: string[];
    ticks?: number;
    disableForReducedMotion?: boolean;
    scalar?: number;
    zIndex?: number;
    resize?: boolean;
    useWorker?: boolean;
  }
  interface ConfettiFunction {
    (options?: ConfettiOptions): void;
    reset(): void;
  }
  const confetti: ConfettiFunction;
  export default confetti;
}