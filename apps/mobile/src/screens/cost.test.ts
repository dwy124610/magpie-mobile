/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { completeCost, costLabel } from '@magpie-mobile/protocol';

test('only complete prices are formatted as money; explicit zero is a real price', () => {
  const display = (costUsd: number, costComplete?: boolean) => costLabel(completeCost({ costUsd, costComplete }));
  expect(display(0)).toBe('未计价'); // Old gateways cannot distinguish zero from missing.
  expect(display(0, false)).toBe('未计价');
  expect(display(1.25, false)).toBe('未计价'); // A known subtotal isn't the total.
  expect(display(0, true)).toBe('$0.00');
  expect(display(1.25, true)).toBe('$1.25');
  expect(display(0.000015, true)).toBe('< $0.0001');
});
