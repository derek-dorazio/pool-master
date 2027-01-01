import { displayString, profileWords, type ProfileDisplaySection, type ProfileIdentity } from '@poolmaster/contract/display-strings';

/** One fact in a profile's view. */
type ProfileFact = { id: string; label: string; value: string };

/**
 * What a profile's view says about its words (#2194): its description for agents and root admins,
 * and what commissioners and members read, the name and line seeded for its code. A profile with
 * none seeded yet (one added here) shows its own name, and says its line is not written yet.
 */
export function profileWordsFacts(section: ProfileDisplaySection, profile: ProfileIdentity & { description: string }): ProfileFact[] {
  const words = profileWords(section, profile);
  return [
    { id: 'description', label: displayString('page.rootAdmin.profilesDescription'), value: profile.description },
    { id: 'shown-as', label: displayString('page.rootAdmin.profilesShownAs'), value: words.name },
    { id: 'shown-line', label: displayString('page.rootAdmin.profilesShownLine'), value: words.description ?? displayString('page.rootAdmin.profilesLineNotSeeded') },
  ];
}
