import { add, multiply } from "./math";

export class Calculator {
  sum(values: number[]): number {
    return values.reduce((acc, v) => add(acc, v), 0);
  }

  product(values: number[]): number {
    return values.reduce((acc, v) => multiply(acc, v), 1);
  }
}
