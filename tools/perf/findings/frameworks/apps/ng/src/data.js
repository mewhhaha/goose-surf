const F='Ada Grace Linus Edsger Barbara Donald Alan Margaret Dennis Ken Frances John Radia Tim Hedy'.split(' '), L='Hopper Stone Rivers Baker Clark Moreno Singh Kim Novak Haas Olsen Pereira'.split(' ');
export const R=['Admin','Editor','Viewer','Billing'];
export const make=(n,from=0)=>Array.from({length:n},(_,k)=>{const i=k+from;return {id:i+1,name:F[i*7%15]+' '+L[i*5%12],email:`user${i}@example.test`,role:R[i%4],amount:(i*7919)%10000/10,date:`2024-0${1+i%9}-${10+i%19}`,active:i%3>0}});
export const money=x=>x.toFixed(2)+' kr';
