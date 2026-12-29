# Developer guide: testing and releasing screens

The platform administrator account (VSCodesLabs in the demo data) is the **developer**. A developer sees every screen of
every salon, finished or not; owners and staff see only the screens that have been released. This guide explains how to
test a screen in a real salon and how to deliver it.

## The three ideas

1. **Working inside a salon (support mode).** Sign in as the platform administrator, open **Platform → Salons**, open a
   salon and press **Open salon (support mode)**. You land on that salon's own home screen with the owner's menu and every
   permission the salon's switched-on features allow. A *Support mode* banner with **Back to platform** stays on screen;
   the session runs out on its own after a while. Inside a salon a developer also sees the screens still in development,
   marked *In development* in the menu.
2. **Screen releases.** Under **Platform → Screens** every screen has a switch. *On* means *live*: everyone whose role
   allows it sees the screen. *Off* means *in development*: only developers can open it. Nobody else sees it in the menu,
   and typing its address shows a calm "… is not ready yet" page. Changes apply at once; people with the app already open
   catch up the next time they click or return to the tab. This is for every salon at once and sits on top of the
   per-salon controls on a salon's page (features switched off, screens hidden per role): a screen shows only when it is
   live **and** not hidden for that role.
3. **Where the API is concerned.** For screens whose data nothing else uses (Offers, Campaigns, Message templates,
   Automations and Activity log) the API also refuses the data while the screen is in development
   (`403 SCREEN_NOT_RELEASED`), so holding a screen back is not only cosmetic. Screens that share endpoints with others
   (for example Walk-ins, Reports, Customer groups) are hidden but their data stays available, because blocking it would
   break screens that are live.

Every release decision and every support visit is written to the activity log with the developer's name, and everything a
developer changes inside a salon is recorded under their own name, not the owner's.

## Delivering a new screen

1. **Register it.** Add it to `SCREENS` in `packages/shared/src/screens.ts` with a label, a group and the address it lives
   at (`paths`). To keep it from salons until it is ready, add its key to `STARTS_IN_DEVELOPMENT` in
   `packages/shared/src/screen-releases.ts`; only add it to `SCREEN_API` there if the endpoints you add are used by no
   other screen.
2. **Wire it in.** Add the route in `apps/web/src/app/router.tsx` and the menu item in
   `apps/web/src/components/layout/nav.ts` with `screen: 'your_screen_key'`. The menu and the page gate find the screen by
   its address and hide it from everyone but developers with no further code.
3. **Test it for real.** Deploy as usual. Nobody but you can see it. Open a pilot or demo salon in support mode, work
   through the screen with the owner's rights, and check it as other roles by signing in as them (the demo accounts are
   in the README).
4. **Release it.** *Platform → Screens*, switch the screen on, confirm. It appears for every salon whose roles allow it.
   If something goes wrong, switch it off again: the screen disappears immediately and your data is untouched.

A screen already in the list is `live` by default so that nothing a salon uses today disappears. To pull one back for
more work, switch it off in the same place.

## An example in the list

*Messages → Automations* starts in development: owners and staff do not see it, and the API refuses
`/notification-automations` to them, until you switch it on under *Platform → Screens*. Open a salon in support mode to
try it first.

## Good habits

* Test in the **demo salon** (or a salon created for testing), not a customer's live salon: in support mode you hold the
  owner's rights and what you change is real data for that salon.
* Keep the number of platform administrators small, and keep two-step sign-in on for each (it is required in production).
* A release switch is not a substitute for a code review or for tests; it is the last step after them.
