// What a class's static fields and blocks see of the class. The answers of the two browsers have to be the same.
// field: new in a static field has its instance fields. block: a static block calls a later static method. new: new in a static block calls a later method.
export default async ({ page, phase }) => {
  await phase('static order', () => page.evaluate(() => {
    const tries = {
      'field': 'class A{static one=new A;list={}}; return typeof A.one.list',
      'block': 'class B{static{B.n=B.m()}static m(){return 5}}; return B.n',
      'new': 'class C{static{C.one=new C}constructor(){this.v=this.m()}m(){return 7}}; return C.one.v',
    };
    return Object.fromEntries(Object.entries(tries).map(([k, code]) => { try { return [k, new Function(code)()]; } catch (e) { return [k, e.name]; } }));
  }));
};
