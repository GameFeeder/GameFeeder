import renderPlain from 'src/markup/renderers/plain.js';
import DotaProvider from 'src/providers/dota_provider.js';

describe('Dota provider', () => {
  test('summarizes the changes of a patch', () => {
    // The shape that the datafeed returns
    const summary = DotaProvider.summarizePatch({
      general_notes: [
        { title: 'Global Mechanics', generic: [{}, {}] },
        { title: 'Map Objectives', generic: [{}] },
      ],
      heroes: [{}],
      items: [{}, {}],
    });

    expect(renderPlain(summary)).toBe(
      '- 3 generic changes\n- 1 hero change\n- 2 item changes\n- 0 neutral item changes',
    );
  });
});
