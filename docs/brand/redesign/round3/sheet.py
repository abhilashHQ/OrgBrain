import os
from PIL import Image
d=os.environ['TEMP']+'/r3-'
def st(o,n):
    a=[Image.open(d+k+'.png').convert('RGB').crop((0,60,1440,790)) for k in n]
    s=Image.new('RGB',(1440,730*len(a))); [s.paste(i,(0,730*j)) for j,i in enumerate(a)]; s.save(d+o)
st('a.png',['engraved-light','paper-light','halftone-light-jira']); st('b.png',['engraved-dark-slack','paper-dark-google_drive','halftone-dark'])
a=[Image.open(d+k+'-light-phone.png').convert('RGB') for k in('engraved','halftone','paper')]
s=Image.new('RGB',(1170,844)); [s.paste(i,(390*j,0)) for j,i in enumerate(a)]; s.save(d+'c.png')
