import type { Lesson } from './lesson';

const el = (id: string) => document.getElementById(id)!;

/** Keep the map, strips, radio and ordinary command bar available during training. */
export function renderLesson(lesson: Lesson) {
  const { step, waiting, answered, example } = lesson;
  const input = el('cmd') as HTMLInputElement;
  document.body.classList.add('training');
  el('lesson').hidden = false;
  el('lesson-progress').textContent = step
    ? `${step.station}  /  ${lesson.index + 1} of ${lesson.total}`
    : 'Shift complete';
  const progress = el('lesson-meter') as HTMLProgressElement;
  progress.max = lesson.total;
  progress.value = lesson.index + Number(answered);
  el('lesson-title').textContent = !step ? 'One departure and one arrival handled'
    : waiting ? 'Watch what happens' : step.title;
  el('lesson-text').textContent = waiting ? step!.wait! :
    step?.explain ?? 'You checked who was calling, gave each pilot a clear stopping point and kept runway 28 clear until the arrival left it. Try Tower with light traffic. The clock runs continuously there. Press Ctrl+Space to pause and F2 to build a clearance.';
  el('lesson-text').hidden = answered;
  el('lesson-status').textContent = !step ? 'Complete' : waiting ? 'Traffic moving at 12×' : 'Clock paused';
  el('lesson-skip').hidden = !waiting;

  const focus = step && !waiting && !answered ? step.focus : '';
  document.body.dataset.lessonFocus = focus;
  el('lesson-look').hidden = !focus;
  el('lesson-source').textContent = focus === 'Map' ? lesson.view : focus === 'Weather' ? 'Top bar' : focus;
  el('lesson-cue').textContent = step?.look ?? '';
  const feedback = el('lesson-feedback');
  feedback.textContent = answered ? 'Correct. ' + lesson.feedback : lesson.feedback;
  feedback.classList.toggle('correct', answered);
  const next = el('lesson-continue');
  next.hidden = !answered;
  next.onclick = () => {
    lesson.continueAfterAnswer();
    renderLesson(lesson);
  };
  el('lesson-next').hidden = !!step;
  const choices = el('lesson-choices');
  choices.replaceChildren();
  if (!answered) step?.answers?.forEach((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      lesson.answer(index);
      renderLesson(lesson);
    };
    choices.append(button);
  });

  el('lesson-example').textContent = example;
  el('lesson-draft').hidden = !example;
  el('lesson-send').hidden = !example;
  input.disabled = !example;
  input.placeholder = example ? 'Type here or choose Load draft' : '';
  el('lesson-load').onclick = () => {
    // Use the ordinary input event so the taxi preview works before sending.
    input.value = example;
    input.dispatchEvent(new Event('input'));
    lesson.feedback = '';
    feedback.textContent = '';
    el('cmd-err').textContent = '';
    input.focus();
  };
  if (example) input.focus({ preventScroll: true });
  else if (answered) next.focus({ preventScroll: true });
  else if (step?.answers) el('lesson-title').focus({ preventScroll: true });
  else if (waiting) el('lesson-skip').focus({ preventScroll: true });

  // A taller lesson panel can push the latest readback below the radio viewport.
  if (matchMedia('(max-width: 740px)').matches && !lesson.feedback) {
    window.scrollTo(0, 0);
  }
  const log = el('log');
  log.scrollTop = log.scrollHeight;
  el('lesson').scrollTop = lesson.feedback && !answered ? el('lesson').scrollHeight : 0;
}
