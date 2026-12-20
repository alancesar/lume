const formatter = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})

/** e.g. "Sábado, 19 de dezembro" (Home header). */
export function formatHeaderDate(date: Date): string {
  const text = formatter.format(date)
  return text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1)
}
