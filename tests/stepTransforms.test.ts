import { expect, test } from "bun:test";
import { applyStepTransforms } from "../src/render/stepTransforms";

test("clicks and annotations share one portable pipeline", () => {
  expect(applyStepTransforms('<p>Now</p><p>Later</p><!-- element: class="fragment" --><v-click>Last</v-click>')).toBe('<p>Now</p><p class="fragment">Later</p><span class="fragment">Last</span>');
  expect(applyStepTransforms('<v-clicks><ul><li>A</li><li>B</li></ul></v-clicks>')).toBe('<ul><li class="fragment">A</li><li class="fragment">B</li></ul>');
});
