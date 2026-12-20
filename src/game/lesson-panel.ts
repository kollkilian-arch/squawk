import type { Lesson } from './lesson';

const el = (id: string) => document.getElementById(id)!;

/** Keep the map, strips, radio and ordinary command bar available during training. */
export function renderLesson(lesson: Lesson) {
  const step = lesson.step;
  const input = el('cmd') as HTMLInputElement;
  const example = lesson.example;
  document.body.classList.add('training');
  el('lesson').hidden = false;
  el('lesson-progress').textContent = step
    ? `EDDN  /  ${lesson.index + 1} of ${lesson.total}  ·  ${step.station}`
    : 'EDDN  /  Shift complete';
  const progress = el('lesson-meter') as HTMLProgressElement;
  progress.max = lesson.total;
  progress.value = lesson.index;
  el('lesson-title').textContent = step?.title ?? 'One departure and one arrival handled';
  el('lesson-text').textContent = lesson.waiting ? step!.wait! :
    step?.explain ?? 'You checked readbacks, protected runway 28 and handed flights between stations. Try Tower with light traffic next. In free play the clock keeps running. Use Pause whenever you need time.';
  el('lesson-status').textContent = lesson.waiting ? 'Watching traffic · 12×' : step ? 'Time held' : 'Complete';
  el('lesson-skip').hidden = !lesson.waiting;
  el('lesson-feedback').textContent = lesson.feedback;
  el('lesson-example').textContent = example;
  el('lesson-example').hidden = !example;
  el('lesson-next').hidden = !!step;
  const choices = el('lesson-choices');
  choices.replaceChildren();
  step?.answers?.forEach((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      lesson.answer(index);
      renderLesson(lesson);
    };
    choices.append(button);
  });
  input.disabled = !example;
  input.placeholder = example ? 'Type the full transmission above and press Enter' : '';
  if (example) input.focus();
}
