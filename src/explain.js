// Longer explanations for error codes: `curtain explain E041`.
export const EXPLAIN = {
  E010: [
    "The code can't be read here",
    'Curtain expected something else at this spot. Most often a bracket, a `:` or a `{` is missing just before the mark. Only the declaration with the slip is skipped; the rest of the file is still checked.',
  ],
  E021: [
    'Declared twice',
    'Two things share a name. Functions may share a name when their parameter types differ; everything else needs its own name.',
  ],
  E022: [
    'No global variables',
    'Data that any function can change is the usual reason a small edit breaks something far away. Pass the value in as a `mut` parameter instead, so every function that can change it says so.\n\n  fn add(mut score: i32) { score += 1 }\n  var s = 0\n  add(mut s)',
  ],
  E040: [
    'Changing something fixed',
    '`let` values and plain parameters never change. Use `var` for a variable, or `mut` on the parameter if the caller should see the change.',
  ],
  E041: [
    'Changing something that is in use',
    "A list can't change while a loop is walking through it, and one call can't change a value and read it at the same time. This rule is what makes memory safe without a garbage collector.\n\n  for x in xs { xs.push(x) }          // error\n  for x in xs.copy() { xs.push(x) }   // fine",
  ],
  E049: [
    'A case is missing',
    '`match` has to handle every variant. When you add a variant to an enum, this error lists every place that needs a decision.',
  ],
  E058: ['Division by zero', 'The divisor is the constant 0.'],
  E061: [
    "The type isn't clear",
    'An empty list or `None` could hold anything. Write the type: `var xs: [i32] = []`.',
  ],
  E067: [
    '`mut` missing at the call',
    "A function that changes its argument has to be called with `mut`, so you can see it at the call: `add(mut score)`. With a dot, `list.push(1)`, it isn't needed.",
  ],
  E069: [
    'Not safe in parallel',
    '`par_map` runs many items at once. Each item may read shared values but only return a result, so there is nothing to race on.',
  ],
  E080: [
    'Not possible on the GPU',
    '`world`, `camera` and `sky` also run on the graphics card, which has no text, no growing lists and no recursion. Use numbers, vectors, structs, `if` and loops there.',
  ],
  E100: [
    'Unknown name',
    'Nothing with this name can be seen from here. Check the spelling, or add a `use` line if it lives in a module.',
  ],
  E101: [
    'Wrong type',
    'A value of one type is used where another is needed. Curtain never converts silently, so a rounding or overflow never sneaks in. Convert on purpose: `f32(count)`, `i32(x)`, or `"{x}"` for text.',
  ],
  E102: [
    "The operator doesn't fit",
    "The two sides have different types, or this operator isn't defined for them. You can define operators for your own structs with `op +(a: T, b: T) -> T`.",
  ],
};
