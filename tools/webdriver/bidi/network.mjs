export class NetworkModule { constructor(bidi) { this.bidi = bidi; } prepare(tab) { return tab.send('Network.enable'); } }
export default {};
