import { dCombo } from '../../commands/global/d.combo';
import { lastReply, slashStub } from '../../../vitest/utils/commandStubs';

const mocks = vi.hoisted(() => ({ combo: vi.fn() }));

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));
vi.mock('../../../global/commands/g.combo', () => ({ combo: mocks.combo }));

describe('combo sources', () => {
  it('keeps source fields within the Discord 1024 character limit', async () => {
    const sources = Array.from({ length: 40 }, (_, i) => ({
      title: `Research article number ${i} with a fairly long descriptive title`,
      url: `https://example.org/journal/${i}`,
    }));
    mocks.combo.mockResolvedValue({
      result: 'Caution', definition: 'Be careful', color: 'Yellow', emoji: '⚠️', sources,
    });
    const stub = slashStub({ options: { first_drug: 'lsd', second_drug: 'mdma' } });
    expect(await dCombo.execute(stub as never)).toBe(true);
    const embeds = lastReply(stub).embeds as Array<{ data: { fields: Array<{ value: string }> } }>;
    const research = embeds[0].data.fields[0];
    expect(research.value.length).toBeLessThanOrEqual(1024);
    expect(research.value).toContain('more');
  });
});
