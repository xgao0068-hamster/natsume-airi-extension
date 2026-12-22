import { resizeNatsume } from './resize-natsume'

export default async function Command() {
  await resizeNatsume('smaller')
}
