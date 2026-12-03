export function completeCost({ costUsd, costComplete }: { costUsd: number; costComplete?: boolean }) {
  return costComplete === true ? costUsd : undefined;
}

export function costLabel(value: number | undefined) {
  if (value === undefined) return '未计价';
  if (value > 0 && value < 0.0001) return '< $0.0001';
  return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}
