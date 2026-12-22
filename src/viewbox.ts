import type {
  FitAlignment,
  FitToBoxOptions,
  PathBounds,
  Point,
  TransformOrigin,
  ViewBox,
  ViewBoxInput
} from './types.js';

export function parseViewBox(input: ViewBoxInput): ViewBox {
  if (typeof input !== 'string') {
    return input;
  }

  const values = input
    .trim()
    .split(/[\s,]+/)
    .map(Number);

  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
    throw new Error(`Invalid viewBox string: ${input}`);
  }

  const [x = 0, y = 0, width = 0, height = 0] = values;
  return { x, y, width, height };
}

export function resolveOrigin(viewBox: ViewBox, origin: TransformOrigin = 'center'): Point {
  if (origin === 'center') {
    return {
      x: viewBox.x + viewBox.width / 2,
      y: viewBox.y + viewBox.height / 2
    };
  }
  return origin;
}

const ALIGNMENT_FACTOR: Record<FitAlignment, number> = { min: 0, mid: 0.5, max: 1 };

export function parseFitToBoxSpec(input: string): {
  viewBox: ViewBox;
  options: FitToBoxOptions;
} {
  const tokens = input.trim().split(/[\s,]+/);
  const values = tokens.slice(0, 4).map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
    throw new Error(`Invalid fit-to-box string: ${input}`);
  }

  const [x = 0, y = 0, width = 0, height = 0] = values;
  const modeToken = tokens
    .slice(4)
    .find((token) => /^(?:meet|slice|fit|none|move)$/i.test(token));
  const alignmentToken = tokens
    .slice(4)
    .find((token) => /^x(?:min|mid|max)y(?:min|mid|max)$/i.test(token));
  const alignment = alignmentToken?.match(/^x(min|mid|max)y(min|mid|max)$/i);

  return {
    viewBox: { x, y, width, height },
    options: {
      mode: (modeToken?.toLowerCase() as FitToBoxOptions['mode']) ?? 'meet',
      alignX: (alignment?.[1]?.toLowerCase() as FitAlignment | undefined) ?? 'mid',
      alignY: (alignment?.[2]?.toLowerCase() as FitAlignment | undefined) ?? 'mid'
    }
  };
}

export function fitBoundsToViewBox(
  source: PathBounds,
  targetInput: ViewBoxInput,
  options: FitToBoxOptions = {}
): [number, number, number, number, number, number] {
  // More than four tokens means the string carries a mode and/or alignment after the box.
  const parsed = typeof targetInput === 'string' && targetInput.trim().split(/[\s,]+/).length > 4
    ? parseFitToBoxSpec(targetInput)
    : { viewBox: parseViewBox(targetInput), options: {} };
  const target = parsed.viewBox;
  const { mode = 'meet', alignX = 'mid', alignY = 'mid' } = { ...parsed.options, ...options };
  const resolvedMode = mode === 'none' ? 'fit' : mode;

  if (![target.x, target.y, target.width, target.height].every(Number.isFinite)) {
    throw new Error('Target box must contain finite numbers');
  }
  if (target.width < 0 || target.height < 0) {
    throw new Error('Target box width and height cannot be negative');
  }

  const ratioX = source.width === 0 ? 1 : target.width / source.width;
  const ratioY = source.height === 0 ? 1 : target.height / source.height;
  let scaleX = 1;
  let scaleY = 1;

  if (resolvedMode === 'fit') {
    scaleX = ratioX;
    scaleY = ratioY;
  } else if (resolvedMode !== 'move') {
    // A zero-extent axis has no meaningful ratio and must not decide the uniform scale.
    const usableRatios = [
      source.width === 0 ? undefined : ratioX,
      source.height === 0 ? undefined : ratioY
    ].filter((ratio): ratio is number => ratio !== undefined);
    const scale = usableRatios.length === 0
      ? 1
      : resolvedMode === 'slice'
        ? Math.max(...usableRatios)
        : Math.min(...usableRatios);
    scaleX = scale;
    scaleY = scale;
  }

  const x = target.x + (target.width - source.width * scaleX) * ALIGNMENT_FACTOR[alignX];
  const y = target.y + (target.height - source.height * scaleY) * ALIGNMENT_FACTOR[alignY];

  return [scaleX, 0, 0, scaleY, x - source.minX * scaleX, y - source.minY * scaleY];
}
