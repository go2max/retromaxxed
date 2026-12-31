import { HelpWord } from './help/HelpWord'
import { SetUp, type SetUpCard } from './setup/SetUp'
import { GamesCardEntry } from './setup/GamesCardEntry'
import { UNREADABLE_NOTE } from './card-notes'
import { WifiCopies } from './tools/wifi-copies/tool'
import { useLanguage } from './i18n'

/** The first page, before a card is opened: the plug-in text, the sample card, the set-up choices and My cards. */
export function Welcome({
  onSample,
  onFormat,
  setUp,
  guided,
  presetCardId,
  onGuided
}: {
  onSample: () => void
  onFormat: () => void
  setUp: { cards: SetUpCard[]; onPick: (id: string) => void }
  guided: boolean
  presetCardId?: string
  onGuided: (on: boolean) => void
}) {
  const { t } = useLanguage()
  // While the guided new-cards page is open, it has the whole area: the intro and the other choices are hidden (not
  // unmounted, so the set-up keeps its place). The state lives in App, which also hides "My cards" then.
  const focused = guided
  // The title's word for the SD card is a help word, so the sentence is cut at its mark and the word put back in.
  const [titleBefore, titleAfter] = t('start.intro.title').split('{card}')
  return (
    <section className="welcome">
      <div className="welcome-intro" hidden={focused}>
        <h1>
          {titleBefore}
          <HelpWord id="sd-card">{t('start.intro.card')}</HelpWord>
          {titleAfter}
        </h1>
        <p>{t('start.intro.text')}</p>
        {/* Always shown: the computer asks the moment a card goes in, before the app has read it. */}
        <p className="callout">{UNREADABLE_NOTE}</p>
        <p>{t('start.sample.question')}</p>
        <button className="outline" onClick={onSample}>
          {t('start.sample.button')}
        </button>
        {/* Copies made over Wi-Fi need no card: the list and Save a copy work from here. */}
        <WifiCopies hideWhenEmpty run={(action, args) => window.studio.runTool('', 'wifi-copies', action, args)} />
      </div>
      {/* Not rendered (not just hidden) while the guided steps are open: the class on it would show it anyway. */}
      <SetUp
        {...setUp}
        presetCardId={presetCardId}
        onFocus={onGuided}
        extra={focused ? null : <GamesCardEntry onFormat={onFormat} />}
      />
    </section>
  )
}
