import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { sizeParts } from './format'

/** Sizes, speeds and dates in the user's language (Persian digits and calendar for fa). */
export function useFormatters() {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  return useMemo(() => {
    const number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 })
    const date = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' })
    const size = (bytes: number): string => {
      const { value, unit } = sizeParts(bytes)
      return t(`files.units.${unit}`, { value: number.format(value) })
    }
    return {
      size,
      rate: (bytesPerSecond: number): string =>
        t('files.perSecond', { size: size(bytesPerSecond) }),
      date: (ms: number): string => date.format(ms),
      seconds: (seconds: number): string =>
        seconds < 60
          ? t('files.secondsLeft', { count: seconds })
          : t('files.minutesLeft', { count: Math.ceil(seconds / 60) }),
    }
  }, [language, t])
}
