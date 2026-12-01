// Small helpers shared by every page.
export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) e.append(k);
  return e;
}

export const rupees = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);

// A picture for each menu item, guessed from its name and category.
export function icon({ name, category = '' }) {
  const s = `${name} ${category}`.toLowerCase();
  const rules = [
    [/combo/, '🎁'], [/popcorn/, '🍿'], [/water/, '💧'], [/coffee|\btea\b/, '☕'], [/ice.?cream/, '🍨'],
    [/pepsi|cola|juice|drink|soda/, '🥤'], [/samosa/, '🥟'], [/puff/, '🥐'], [/burger/, '🍔'],
    [/pizza/, '🍕'], [/fries/, '🍟'], [/sandwich/, '🥪'], [/nacho/, '🌮'], [/chocolate/, '🍫'],
  ];
  return rules.find(([re]) => re.test(s))?.[1] ?? '🍽️';
}
