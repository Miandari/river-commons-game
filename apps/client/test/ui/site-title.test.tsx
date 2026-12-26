// The tab's title names the screen and the site: the studies' "The orchard game", or on the play
// site the play file's name, which the play pages provide to every screen they share with the
// studies (the game, the instruction pages, practice).
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SITE_TITLE, SiteTitleContext, Title, useScreenTitle } from '../../src/ui/Page.js';

function Screen({ name }: { name: string }) {
  useScreenTitle(name);
  return null;
}

describe('the tab title', () => {
  it('names the studies "The orchard game" by default', () => {
    expect(SITE_TITLE).toBe('The orchard game');
    render(<Screen name="The game" />);
    expect(document.title).toBe('The game: The orchard game');
  });

  it('names the site the play pages give, on the shared screens too', () => {
    const { unmount } = render(
      <SiteTitleContext.Provider value="Clean Up">
        <Screen name="The game" />
      </SiteTitleContext.Provider>,
    );
    expect(document.title).toBe('The game: Clean Up');
    unmount();
    render(
      <SiteTitleContext.Provider value="Clean Up">
        <Title>The field</Title>
      </SiteTitleContext.Provider>,
    );
    expect(document.title).toBe('The field: Clean Up');
  });

  it('is the screen alone when no site name is known yet', () => {
    render(
      <SiteTitleContext.Provider value="">
        <Screen name="Opening" />
      </SiteTitleContext.Provider>,
    );
    expect(document.title).toBe('Opening');
  });
});
