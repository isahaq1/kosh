/**
 * Social network adapters (RFC 0041 item 9, part 3): one per network, chosen by the account's network. An adapter
 * publishes a post on an account and, when it can, reads its figures back. Credentials never come from the
 * database: the account names the environment variable that holds them.
 *
 * The **test adapter** stands in for a network in development and tests: it publishes into memory, refuses a text
 * containing `#refuse`, and its figures are what a test sets. Real networks (Facebook pages, LinkedIn pages, X) are
 * added as adapters once certified on their developer accounts (RFC 0034 step 2).
 */

/** What an adapter is given to publish. */
export interface SocialPostInput {
  /** The account's id at the network (a page id), as written on the account. */
  readonly target: string;
  /** The token or key, read from the environment variable the account names. */
  readonly secret: string | undefined;
  readonly text: string;
  readonly link: string | null;
  readonly image: {
    readonly name: string;
    readonly mime: string;
    readonly bytes: Uint8Array;
  } | null;
}

/** What the network answered: its id of the post and where people see it. */
export interface Published {
  readonly id: string;
  readonly url: string | null;
}

export interface SocialFigures {
  readonly likes: number;
  readonly comments: number;
  readonly shares: number;
}

export interface SocialAdapter {
  /** The network key the accounts name (`test`, `facebook`, …). */
  readonly network: string;
  publish(input: SocialPostInput): Promise<Published>;
  /** The post's figures now, when the network gives them. */
  figures?(input: {
    target: string;
    secret: string | undefined;
    id: string;
  }): Promise<SocialFigures>;
}

const adapters = new Map<string, SocialAdapter>();

/** Makes an adapter the one for its network. */
export function registerSocialAdapter(adapter: SocialAdapter): void {
  adapters.set(adapter.network, adapter);
}

export function socialAdapter(network: string): SocialAdapter | undefined {
  return adapters.get(network);
}

/** The test network: what it published, and the figures a test gives a post. */
export interface TestNetwork extends SocialAdapter {
  readonly posts: { id: string; target: string; text: string; image: string | null }[];
  setFigures(id: string, figures: SocialFigures): void;
}

export function testSocialAdapter(): TestNetwork {
  const posts: { id: string; target: string; text: string; image: string | null }[] = [];
  const figures = new Map<string, SocialFigures>();
  return {
    network: 'test',
    posts,
    setFigures(id, f) {
      figures.set(id, f);
    },
    async publish(input) {
      if (input.text.includes('#refuse'))
        throw new Error('The network refused the post (#refuse).');
      const id = `test-${posts.length + 1}`;
      posts.push({ id, target: input.target, text: input.text, image: input.image?.name ?? null });
      return { id, url: `https://social.test/${input.target}/posts/${id}` };
    },
    async figures({ id }) {
      return figures.get(id) ?? { likes: 0, comments: 0, shares: 0 };
    },
  };
}

// The test network is always there: an account set to it posts nowhere real.
registerSocialAdapter(testSocialAdapter());
