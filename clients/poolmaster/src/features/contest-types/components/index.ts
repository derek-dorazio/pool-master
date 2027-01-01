/**
 * The contest type pieces: the drawn pictures and the three steps of how a pool runs. A page imports
 * them from here, and `no-page-styling.test.tsx` holds that none takes a class or a style.
 *
 * `email-illustrations.tsx` is left out on purpose: only the script that draws the email pictures
 * and its test load it, so it never joins the app's bundle.
 */
export { HowItWorksSteps, HowItWorksStrip } from './how-it-works';
export { FormatIllustration, SportIllustration, StepIllustration, type StepPicture } from './illustrations';
