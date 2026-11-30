import { Fusion } from './fusion.js'
import { parsePacket } from './packet.js'

let fusion
self.onmessage = ({ data }) => {
  try {
    if (data.type === 'load') {
      fusion = new Fusion(parsePacket(data.buffer))
      self.postMessage({ type: 'loaded', token: data.token })
      return
    }
    if (!fusion || data.type !== 'seek') throw new Error('No capture is open.')
    const { positions, colors, limited } = fusion.seek(data.index, data.size)
    self.postMessage({ type: 'points', token: data.token, index: data.index, size: data.size, positions, colors, limited }, [positions.buffer, colors.buffer])
  } catch (error) {
    self.postMessage({ type: 'error', token: data.token, message: error.message })
  }
}
